import io
import json
import logging
import socket
import tempfile
import zipfile
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from backups.service import user_directory
from models import Attachment, BBTalk, User

BASE = '/api/v1/bbtalk'
CONFIG = BASE + '/settings/storage'
FILES = '/api/v1/attachments/files'

SVG_BYTES = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'


@pytest.fixture
def mock_s3():
    client = MagicMock()
    client.__enter__.return_value = client
    client.get_object.side_effect = lambda **kw: {'Body': io.BytesIO(b's3-bytes')}
    client.generate_presigned_url.return_value = 'https://bucket.example/presigned'
    with patch('storage.backends.boto3.client', return_value=client) as factory:
        yield client, factory


def make_other_user(app, email='second-user@example.com', password='second-password-2026'):
    with TestClient(app) as other:
        res = other.post(
            BASE + '/auth/register',
            json={'email': email, 'password': password},
        )
        assert res.status_code == 201, res.text
        tokens = res.json()
    return tokens


# ---------------------------------------------------------------------------
# 1. SVG XSS protection & sandbox CSP headers
# ---------------------------------------------------------------------------


def test_svg_upload_blocked_by_default_and_sandboxed_when_present(app, client):
    # Default ALLOW_SVG_UPLOAD=False rejects new SVG upload
    denied = client.post(FILES, files={'file': ('vector.svg', SVG_BYTES, 'image/svg+xml')})
    assert denied.status_code == 400

    # Normal image gets sandbox CSP + nosniff and inline preview
    png = client.post(FILES, files={'file': ('pic.png', b'\x89PNG\r\n\x1a\n', 'image/png')}).json()
    png_preview = client.get(png['preview_url'])
    assert png_preview.status_code == 200
    assert png_preview.headers['content-security-policy'] == 'sandbox'
    assert png_preview.headers['x-content-type-options'] == 'nosniff'
    assert png_preview.headers['content-disposition'].startswith('inline')

    png_download = client.get(png['download_url'])
    assert png_download.status_code == 200
    assert png_download.headers['content-security-policy'] == 'sandbox'
    assert png_download.headers['x-content-type-options'] == 'nosniff'
    assert png_download.headers['content-disposition'].startswith('attachment')

    # Opt-in ALLOW_SVG_UPLOAD=True allows upload, but /preview STILL forces attachment + sandbox
    app.state.settings.allow_svg_upload = True
    svg = client.post(FILES, files={'file': ('vector.svg', SVG_BYTES, 'image/svg+xml')})
    assert svg.status_code == 201, svg.text
    svg_data = svg.json()

    # Even after disabling allow_svg_upload again (legacy SVG scenario), preview forces attachment
    app.state.settings.allow_svg_upload = False
    preview = client.get(svg_data['preview_url'])
    assert preview.status_code == 200
    assert preview.headers['content-security-policy'] == 'sandbox'
    assert preview.headers['x-content-type-options'] == 'nosniff'
    assert preview.headers['content-disposition'].startswith('attachment')


# ---------------------------------------------------------------------------
# 2. S3 Endpoint SSRF blocking & USER_CUSTOM_S3_ENABLED toggle
# ---------------------------------------------------------------------------


def test_s3_endpoint_ssrf_blocked_across_crud_test_and_rebinding(app, client, mock_s3):
    _, factory = mock_s3
    base_payload = {
        'name': 'evil-s3',
        'storage_type': 's3',
        's3_access_key_id': 'ak',
        's3_secret_access_key': 'sk',
        's3_bucket_name': 'bucket',
        'is_active': True,
    }

    # Direct IP / HTTP / metadata endpoints blocked on create without calling boto3
    for bad_url in (
        'http://169.254.169.254',
        'https://169.254.169.254',
        'http://127.0.0.1:9000',
        'https://127.0.0.1:9000',
        'http://s3.public.example',
    ):
        res = client.post(CONFIG, json={**base_payload, 's3_endpoint_url': bad_url})
        assert res.status_code == 400, bad_url
    factory.assert_not_called()

    # Hostname resolving to private IP blocked on create
    private_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('10.0.0.8', 443))]
    with patch('storage.security.socket.getaddrinfo', return_value=private_dns):
        res = client.post(
            CONFIG, json={**base_payload, 's3_endpoint_url': 'https://internal.example.com'}
        )
        assert res.status_code == 400
    factory.assert_not_called()

    # Public DNS allowed on create
    public_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('93.184.216.34', 443))]
    with patch('storage.security.socket.getaddrinfo', return_value=public_dns):
        created = client.post(
            CONFIG, json={**base_payload, 's3_endpoint_url': 'https://s3.public.example'}
        )
        assert created.status_code == 201, created.text
        cfg_id = created.json()['id']

    # Edit to private endpoint blocked
    assert (
        client.patch(f'{CONFIG}/{cfg_id}', json={'s3_endpoint_url': 'https://169.254.169.254'}).status_code
        == 400
    )

    # DNS rebinding: hostname now resolves to cloud metadata IP -> blocked on test & upload
    metadata_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('169.254.169.254', 443))]
    with patch('storage.security.socket.getaddrinfo', return_value=metadata_dns):
        assert client.post(f'{CONFIG}/{cfg_id}/test').status_code == 400
        assert (
            client.post(FILES, files={'file': ('rebind.txt', b'data')}).status_code == 400
        )
    factory.assert_not_called()

    # Explicit opt-in for self-hosted LAN HTTP MinIO succeeds
    app.state.settings.s3_allow_private_endpoints = True
    app.state.settings.s3_allow_http_endpoint = True
    lan = client.post(
        CONFIG,
        json={
            **base_payload,
            'name': 'lan-minio',
            's3_endpoint_url': 'http://192.168.1.10:9000',
        },
    )
    assert lan.status_code == 201, lan.text
    test_res = client.post(f"{CONFIG}/{lan.json()['id']}/test")
    assert test_res.status_code == 200 and test_res.json()['success']
    factory.assert_called()


def test_user_custom_s3_disabled_blocks_ordinary_users_but_preserves_reads_and_staff(
    app, client, mock_s3
):
    # Pre-create an S3 config and upload a file while enabled
    created = client.post(
        CONFIG,
        json={
            'name': 'existing-s3',
            'storage_type': 's3',
            's3_access_key_id': 'ak',
            's3_secret_access_key': 'sk',
            's3_bucket_name': 'bucket',
            'is_active': True,
        },
    ).json()
    uploaded = client.post(FILES, files={'file': ('existing.txt', b'hello')}).json()

    # Disable custom S3 for ordinary users
    app.state.settings.user_custom_s3_enabled = False

    res_create = client.post(
        CONFIG,
        json={
            'name': 'new-s3',
            'storage_type': 's3',
            's3_access_key_id': 'ak',
            's3_secret_access_key': 'sk',
            's3_bucket_name': 'bucket',
        },
    )
    assert res_create.status_code == 403
    assert res_create.json()['code'] == 'custom_s3_disabled'

    res_edit = client.patch(f"{CONFIG}/{created['id']}", json={'name': 'renamed'})
    assert res_edit.status_code == 403
    assert res_edit.json()['code'] == 'custom_s3_disabled'

    res_test_active = client.post(f'{CONFIG}/test')
    assert res_test_active.status_code == 403
    assert res_test_active.json()['code'] == 'custom_s3_disabled'

    res_test_by_id = client.post(f"{CONFIG}/{created['id']}/test")
    assert res_test_by_id.status_code == 403
    assert res_test_by_id.json()['code'] == 'custom_s3_disabled'

    # Existing attachment read & export still work
    preview = client.get(uploaded['preview_url'], follow_redirects=False)
    assert preview.status_code == 302
    exported = client.get(
        BASE + '/data/export', params={'format': 'zip', 'include_attachments': 'true'}
    )
    assert exported.status_code == 200

    # Staff user is still allowed to configure & test S3
    with app.state.sessions() as db:
        db.get(User, app.state.owner_id).is_staff = True
        db.commit()
    assert client.post(f"{CONFIG}/{created['id']}/test").status_code == 200


# ---------------------------------------------------------------------------
# 3. Unified registration password strength validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    'email,password',
    [
        ('shortpw@example.com', 'abc1234'),
        ('digitsonly@example.com', '1234567890'),
        ('weakpass1@example.com', 'password'),
        ('weakpass2@example.com', 'Password123'),
        ('weakpass3@example.com', 'qwerty123'),
        ('SameNameUser@example.com', 'samenameuser'),
        ('SameEmail@example.com', 'sameemail@example.com'),
    ],
)
def test_registration_rejects_weak_passwords(app, email, password):
    with TestClient(app) as anon:
        res = anon.post(
            BASE + '/auth/register',
            json={'email': email, 'password': password},
        )
        assert res.status_code == 400
        assert 'error' in res.json()
    with app.state.sessions() as db:
        assert db.scalar(select(User).where(User.email == email.lower())) is None


def test_registration_accepts_strong_password(app):
    with TestClient(app) as anon:
        res = anon.post(
            BASE + '/auth/register',
            json={'email': 'stronguser@example.com', 'password': 'Strong-Password-2026'},
        )
        assert res.status_code == 201
        assert res.json()['access']


# ---------------------------------------------------------------------------
# 4. Public endpoint privacy stripping & PUBLIC_FEED_ENABLED toggle
# ---------------------------------------------------------------------------


def test_public_endpoints_strip_context_device_without_mutating_db(app, client):
    assert app.state.settings.public_feed_enabled is False
    app.state.settings.public_feed_enabled = True
    created = client.post(
        BASE,
        json={
            'content': 'hello public world',
            'visibility': 'public',
            'context': {'location': {'city': 'Shanghai'}, 'weather': 'sunny'},
        },
        headers={'User-Agent': 'SecretAgent/9.9'},
    )
    assert created.status_code == 201
    record = created.json()
    uid = record['uid']

    # Owner's authenticated endpoints keep full context including device ip & ua
    assert record['context']['device']['ua'] == 'SecretAgent/9.9'
    owner_detail = client.get(f'{BASE}/{uid}').json()
    assert 'device' in owner_detail['context']
    assert owner_detail['context']['location'] == {'city': 'Shanghai'}

    # Unauthenticated public feed & public detail strip context.device and context.location
    with TestClient(app) as anon:
        feed = anon.get(BASE + '/public').json()
        assert len(feed['items']) == 1
        assert 'device' not in feed['items'][0]['context']
        assert 'location' not in feed['items'][0]['context']
        assert feed['items'][0]['context']['weather'] == 'sunny'

        detail = anon.get(f'{BASE}/public/{uid}').json()
        assert 'device' not in detail['context']
        assert 'location' not in detail['context']
        assert detail['context']['weather'] == 'sunny'

    # DB row was never mutated
    with app.state.sessions() as db:
        stored = db.scalar(select(BBTalk).where(BBTalk.uid == uid))
        assert stored.context['device']['ua'] == 'SecretAgent/9.9'


def test_public_feed_disabled_blocks_public_routes_and_anonymous_attachments(app, client):
    file = client.post(FILES, files={'file': ('pub.txt', b'public-file')}).json()
    record = client.post(
        BASE,
        json={'content': 'pub post', 'visibility': 'public', 'attachments': [{'uid': file['id']}]},
    ).json()
    uid = record['uid']
    client.post(f'{BASE}/{uid}/comments', json={'content': 'pub comment'})

    other_tokens = make_other_user(app, email='tenant-b@example.com')

    app.state.settings.public_feed_enabled = False

    with TestClient(app) as anon:
        assert anon.get(BASE + '/public').status_code == 404
        assert anon.get(f'{BASE}/public/{uid}').status_code == 404
        assert anon.get(f'{BASE}/public/{uid}/comments').status_code == 404
        assert anon.get(FILES).status_code == 401

    # Owner still accesses their own records & attachments normally
    assert client.get(BASE).json()['total'] == 1
    assert client.get(f'{BASE}/{uid}').status_code == 200
    assert client.get(FILES).json()['total'] == 1

    # Another authenticated tenant cannot enumerate owner's public attachments
    with TestClient(app) as tenant_b:
        tenant_b.headers['Authorization'] = 'Bearer ' + other_tokens['access']
        assert tenant_b.get(FILES).json()['total'] == 0


# ---------------------------------------------------------------------------
# 5. Account deletion physical attachments & backup cleanup
# ---------------------------------------------------------------------------


def test_delete_account_removes_local_s3_attachments_and_backups_only_for_target(
    app, client, mock_s3
):
    cloud, _ = mock_s3

    # Owner creates a local attachment, an S3 attachment, and a server backup
    local_file = client.post(FILES, files={'file': ('local.txt', b'local-bytes')}).json()
    with app.state.sessions() as db:
        local_path = app.state.settings.storage_root / db.get(Attachment, local_file['id']).storage_path
    assert local_path.is_file()

    s3_cfg = client.post(
        CONFIG,
        json={
            'name': 'my-s3',
            'storage_type': 's3',
            's3_access_key_id': 'ak',
            's3_secret_access_key': 'super-secret-s3-key',
            's3_bucket_name': 'bucket',
            'is_active': True,
        },
    ).json()
    s3_file = client.post(
        FILES,
        files={'file': ('cloud.txt', b'cloud-bytes')},
        data={'storage_config_id': str(s3_cfg['id'])},
    ).json()
    with app.state.sessions() as db:
        s3_key = db.get(Attachment, s3_file['id']).storage_path

    # Create a backup for owner
    assert client.post(BASE + '/data/backups').status_code == 201
    owner_backup_dir = user_directory(app.state.owner_id, app.state.settings)
    assert owner_backup_dir.is_dir() and list(owner_backup_dir.glob('*.zip'))

    # Create a second user with their own local attachment and backup
    other_tokens = make_other_user(app, email='survivor@example.com')
    other_id = other_tokens['user']['id']
    with TestClient(app) as other:
        other.headers['Authorization'] = 'Bearer ' + other_tokens['access']
        other_file = other.post(FILES, files={'file': ('keep.txt', b'keep-me')}).json()
        assert other.post(BASE + '/data/backups').status_code == 201
    with app.state.sessions() as db:
        other_local_path = (
            app.state.settings.storage_root / db.get(Attachment, other_file['id']).storage_path
        )
    other_backup_dir = user_directory(other_id, app.state.settings)
    assert other_local_path.is_file() and other_backup_dir.is_dir()

    # Delete owner account
    res = client.post(BASE + '/user/delete-account', json={'password': 'test-password-2026'})
    assert res.status_code == 200

    # Verify owner's local file, S3 object, and backup directory are all removed
    assert not local_path.exists()
    cloud.delete_object.assert_called_with(Bucket='bucket', Key=s3_key)
    assert not owner_backup_dir.exists()

    # Verify other user's data is completely intact
    assert other_local_path.is_file()
    assert other_backup_dir.is_dir() and list(other_backup_dir.glob('*.zip'))


def test_delete_account_succeeds_and_logs_sanitized_warning_when_s3_delete_fails(
    app, client, mock_s3, caplog
):
    cloud, _ = mock_s3
    local_file = client.post(FILES, files={'file': ('local.txt', b'local-bytes')}).json()
    with app.state.sessions() as db:
        local_path = app.state.settings.storage_root / db.get(Attachment, local_file['id']).storage_path

    s3_cfg = client.post(
        CONFIG,
        json={
            'name': 'offline-s3',
            'storage_type': 's3',
            's3_access_key_id': 'ak',
            's3_secret_access_key': 'TOP-SECRET-KEY-999',
            's3_bucket_name': 'bucket',
            'is_active': False,
        },
    ).json()
    client.post(
        FILES,
        files={'file': ('cloud.txt', b'cloud-bytes')},
        data={'storage_config_id': str(s3_cfg['id'])},
    )
    assert client.post(BASE + '/data/backups').status_code == 201
    owner_backup_dir = user_directory(app.state.owner_id, app.state.settings)

    # Simulate remote S3 outage with sensitive text inside exception
    cloud.delete_object.side_effect = OSError('connection refused TOP-SECRET-KEY-999')

    with caplog.at_level(logging.WARNING, logger='services.accounts'):
        res = client.post(BASE + '/user/delete-account', json={'password': 'test-password-2026'})

    assert res.status_code == 200
    assert not local_path.exists()
    assert not owner_backup_dir.exists()
    with app.state.sessions() as db:
        assert db.get(User, app.state.owner_id) is None

    warnings = '\n'.join(rec.getMessage() for rec in caplog.records)
    assert 'Failed to delete s3 attachment' in warnings
    assert 'TOP-SECRET-KEY-999' not in warnings


# ---------------------------------------------------------------------------
# 6. Single-user storage quota (upload & ZIP import)
# ---------------------------------------------------------------------------


def test_user_storage_quota_enforced_on_upload_and_zip_import(app, client):
    # Quota = 0 means unlimited
    app.state.settings.user_storage_quota_bytes = 0
    assert client.post(FILES, files={'file': ('a.txt', b'123456')}).status_code == 201

    # Export a valid ZIP containing that 6-byte attachment for import test later
    exported_zip = client.get(
        BASE + '/data/export', params={'format': 'zip', 'include_attachments': 'true'}
    ).content

    # Set quota to 10 bytes (already using 6 bytes)
    app.state.settings.user_storage_quota_bytes = 10
    over = client.post(FILES, files={'file': ('b.txt', b'12345')})
    assert over.status_code == 413
    assert over.json()['code'] == 'storage_quota_exceeded'

    # Exact fit (6 + 4 = 10) succeeds
    exact = client.post(FILES, files={'file': ('c.txt', b'1234')})
    assert exact.status_code == 201

    # Any further byte fails
    one_more = client.post(FILES, files={'file': ('d.txt', b'x')})
    assert one_more.status_code == 413
    assert one_more.json()['code'] == 'storage_quota_exceeded'

    # Quota enforced during ZIP import into another account (6-byte attachment > 5-byte quota)
    other_tokens = make_other_user(app, email='quota-importer@example.com')
    app.state.settings.user_storage_quota_bytes = 5
    before_files = set(app.state.settings.storage_root.rglob('*'))
    with TestClient(app) as other:
        other.headers['Authorization'] = 'Bearer ' + other_tokens['access']
        imp = other.post(BASE + '/data/import', files={'file': ('export.zip', exported_zip)})
        assert imp.status_code == 413
        assert imp.json()['code'] == 'storage_quota_exceeded'
    # Verify rollback left no new attachment files on disk or in DB
    assert set(app.state.settings.storage_root.rglob('*')) == before_files
    with app.state.sessions() as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(Attachment)
                .where(Attachment.owner_id == str(other_tokens['user']['id']))
            )
            == 0
        )


# ---------------------------------------------------------------------------
# 7. Streaming ZIP export & chunked temp-file import with guaranteed cleanup
# ---------------------------------------------------------------------------


def test_streaming_export_and_import_clean_up_temp_files(app, client):
    file = client.post(FILES, files={'file': ('stream.txt', b'stream-content')}).json()
    client.post(
        BASE,
        json={'content': 'stream record', 'attachments': [{'uid': file['id']}]},
    )

    created_temps: list[Path] = []
    real_ntf = tempfile.NamedTemporaryFile

    def tracking_ntf(*args, **kwargs):
        handle = real_ntf(*args, **kwargs)
        created_temps.append(Path(handle.name))
        return handle

    with patch('api.routes.data.tempfile.NamedTemporaryFile', side_effect=tracking_ntf):
        # 1. ZIP export streams via temp file and deletes it after response
        export_res = client.get(
            BASE + '/data/export', params={'format': 'zip', 'include_attachments': 'true'}
        )
        assert export_res.status_code == 200
        assert len(created_temps) == 1
        assert not created_temps[-1].exists()
        with zipfile.ZipFile(io.BytesIO(export_res.content)) as zf:
            assert 'data.json' in zf.namelist()
            assert 'manifest.json' in zf.namelist()

        # 2. Validate ZIP spools to temp file and cleans up
        val_res = client.post(
            BASE + '/data/validate', files={'file': ('export.zip', export_res.content)}
        )
        assert val_res.status_code == 200 and val_res.json()['valid']
        assert len(created_temps) == 2
        assert not created_temps[-1].exists()

        # 3. Oversized upload to /validate & /import aborts with 413 and cleans up temp file
        app.state.settings.max_import_size = 16
        over_val = client.post(BASE + '/data/validate', files={'file': ('big.json', b'x' * 64)})
        assert over_val.status_code == 413
        assert len(created_temps) == 3
        assert not created_temps[-1].exists()

        over_imp = client.post(BASE + '/data/import', files={'file': ('big.json', b'y' * 64)})
        assert over_imp.status_code == 413
        assert len(created_temps) == 4
        assert not created_temps[-1].exists()

        # 4. Valid JSON import cleans up temp file
        app.state.settings.max_import_size = 1024 * 1024
        valid_json = json.dumps({'version': '1.0', 'bbtalks': [{'content': 'from-stream'}]}).encode()
        imp_res = client.post(BASE + '/data/import', files={'file': ('data.json', valid_json)})
        assert imp_res.status_code == 200 and imp_res.json()['success']
        assert len(created_temps) == 5
        assert not created_temps[-1].exists()


# ---------------------------------------------------------------------------
# 8. Support page password recovery FAQ alignment
# ---------------------------------------------------------------------------


def test_support_page_describes_in_app_email_password_recovery(app):
    with TestClient(app) as anon:
        res = anon.get('/support/')
        assert res.status_code == 200
        assert 'Forgot Password' in res.text
        assert 'verification code' in res.text
        assert 'username' not in res.text.lower()
        assert 'cone@cone387.top' in res.text


def test_storage_edit_valid_endpoint_and_export_failure_cleanup(app, client, mock_s3, tmp_path):
    from backups.transfer import read_import

    public_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('93.184.216.34', 443))]
    with patch('storage.security.socket.getaddrinfo', return_value=public_dns):
        created = client.post(
            CONFIG,
            json={
                'name': 's3-edit',
                'storage_type': 's3',
                's3_access_key_id': 'ak',
                's3_secret_access_key': 'sk',
                's3_bucket_name': 'bucket',
                's3_endpoint_url': 'https://s3.public.example',
                'is_active': True,
            },
        )
        assert created.status_code == 201
        pk = created.json()['id']
        updated = client.patch(
            f'{CONFIG}/{pk}',
            json={'s3_endpoint_url': 'https://s3-2.public.example'},
        )
        assert updated.status_code == 200
        assert updated.json()['s3_endpoint_url'] == 'https://s3-2.public.example'

    # DNS rebinding occurring inside Store.client() propagates 400 APIError from test_config
    private_dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('10.0.0.1', 443))]
    with patch(
        'storage.security.socket.getaddrinfo', side_effect=[public_dns, private_dns]
    ):
        rebind = client.post(f'{CONFIG}/{pk}/test')
        assert rebind.status_code == 400

    # Invalid UTF-8 bytes hit /validate and /import cleanly with temp cleanup
    bad_validate = client.post(BASE + '/data/validate', files={'file': ('bad.json', b'\xff\xfe')})
    assert bad_validate.status_code == 200
    assert not bad_validate.json()['valid']

    bad_import = client.post(BASE + '/data/import', files={'file': ('bad.json', b'\xff\xfe')})
    assert bad_import.status_code == 400

    # Path-based read_import enforces max_size directly
    big_file = tmp_path / 'oversized.json'
    big_file.write_bytes(b'{"version":"1.0"}')
    with pytest.raises(ValueError, match='超过大小限制'):
        read_import(big_file, max_size=4)

    # Export failure cleans up temporary ZIP file
    created_temps: list[Path] = []
    real_ntf = tempfile.NamedTemporaryFile

    def tracking_ntf(*args, **kwargs):
        handle = real_ntf(*args, **kwargs)
        created_temps.append(Path(handle.name))
        return handle

    with (
        patch('api.routes.data.tempfile.NamedTemporaryFile', side_effect=tracking_ntf),
        patch('api.routes.data.DataExporter.export_to_zip', side_effect=RuntimeError('disk error')),
    ):
        with TestClient(app, raise_server_exceptions=False) as no_raise:
            no_raise.headers.update(client.headers)
            failed = no_raise.get(BASE + '/data/export', params={'format': 'zip'})
            assert failed.status_code == 500
    assert len(created_temps) == 1
    assert not created_temps[0].exists()
