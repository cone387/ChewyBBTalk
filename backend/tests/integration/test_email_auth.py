import base64
import hashlib
import json
import re
from datetime import timedelta
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from cli import commands as cli
from core.config import Settings
from core.errors import APIError
from models import EmailCode, Identity, User, now
from services.email_codes import send_email

BASE = '/api/v1/bbtalk'


def _extract_code(body: str) -> str:
    match = re.search(r'(\d{6})', body)
    assert match, f'Expected 6-digit code in email body: {body!r}'
    return match.group(1)


def test_policy_reports_email_modes(app):
    with TestClient(app) as anon:
        app.state.settings.email_code_enabled = True
        app.state.settings.email_verification_required = True
        app.state.settings.recovery_enabled = True
        verified = anon.get(BASE + '/auth/policy')
        assert verified.status_code == 200
        assert verified.headers['cache-control'] == 'no-store'
        assert verified.json() == {
            'registration_enabled': True,
            'email_code_enabled': True,
            'email_verification_required': True,
            'password_recovery_enabled': True,
        }

        app.state.settings.email_code_enabled = False
        app.state.settings.email_verification_required = False
        app.state.settings.recovery_enabled = False
        no_smtp = anon.get(BASE + '/auth/policy')
        assert no_smtp.status_code == 200
        assert no_smtp.json() == {
            'registration_enabled': True,
            'email_code_enabled': False,
            'email_verification_required': False,
            'password_recovery_enabled': False,
        }

        app.state.settings.email_code_enabled = False
        app.state.settings.email_verification_required = True
        app.state.settings.recovery_enabled = False
        strict = anon.get(BASE + '/auth/policy')
        assert strict.status_code == 200
        assert strict.json() == {
            'registration_enabled': True,
            'email_code_enabled': False,
            'email_verification_required': True,
            'password_recovery_enabled': False,
        }


def test_register_verified_smtp_flow(app):
    app.state.settings.email_code_enabled = True
    app.state.settings.email_verification_required = True
    app.state.settings.recovery_enabled = True
    sent = []
    app.state.send_email = lambda to, subject, body: sent.append((to, subject, body))

    with TestClient(app) as anon:
        dup = anon.post(
            BASE + '/auth/email-code/send',
            json={'email': 'OWNER@example.com', 'purpose': 'register'},
        )
        assert dup.status_code == 400

        send_res = anon.post(
            BASE + '/auth/email-code/send',
            json={'email': ' Alice@Example.COM ', 'purpose': 'register'},
        )
        assert send_res.status_code == 200
        assert send_res.json()['cooldown_seconds'] == 60
        assert len(sent) == 1
        assert sent[0][0] == 'alice@example.com'
        code = _extract_code(sent[0][2])

        wrong = '000000' if code != '000000' else '999999'
        bad_reg = anon.post(
            BASE + '/auth/register',
            json={
                'email': 'alice@example.com',
                'password': 'Strong-Password-2026',
                'code': wrong,
            },
        )
        assert bad_reg.status_code == 400
        with app.state.sessions() as db:
            code_row = db.scalar(
                select(EmailCode).where(
                    EmailCode.email == 'alice@example.com', EmailCode.purpose == 'register'
                )
            )
            assert code_row is not None and code_row.attempts == 1

        ok_reg = anon.post(
            BASE + '/auth/register',
            json={
                'email': ' Alice@Example.COM ',
                'password': 'Strong-Password-2026',
                'code': code,
            },
        )
        assert ok_reg.status_code == 201, ok_reg.text
        data = ok_reg.json()
        assert data['access'] and data['refresh']
        assert data['user']['email'] == 'alice@example.com'
        assert re.fullmatch(r'u_[0-9a-f]{12}', data['user']['username'])
        assert data['user']['display_name'] == 'alice'

    with app.state.sessions() as db:
        identity = db.scalar(
            select(Identity).where(
                Identity.identifier == 'alice@example.com', Identity.identity_type == 'password'
            )
        )
        assert identity is not None and identity.is_verified is True


def test_register_no_smtp_self_hosted_mode(app):
    app.state.settings.email_code_enabled = False
    app.state.settings.email_verification_required = False
    with TestClient(app) as anon:
        res = anon.post(
            BASE + '/auth/register',
            json={'email': 'SelfHost@Example.COM', 'password': 'Strong-Password-2026'},
        )
        assert res.status_code == 201, res.text
        assert res.json()['user']['email'] == 'selfhost@example.com'
    with app.state.sessions() as db:
        identity = db.scalar(
            select(Identity).where(Identity.identifier == 'selfhost@example.com')
        )
        assert identity is not None and identity.is_verified is False


def test_register_strict_unconfigured_guard(app, client):
    app.state.settings.email_code_enabled = False
    app.state.settings.email_verification_required = True
    with TestClient(app) as anon:
        send_res = anon.post(
            BASE + '/auth/email-code/send',
            json={'email': 'new@example.com', 'purpose': 'register'},
        )
        assert send_res.status_code == 503
        assert send_res.json()['code'] == 'email_auth_disabled'

        reg_res = anon.post(
            BASE + '/auth/register',
            json={'email': 'new@example.com', 'password': 'Strong-Password-2026'},
        )
        assert reg_res.status_code == 503
        assert reg_res.json()['code'] == 'email_auth_disabled'

    change_send = client.post(
        BASE + '/user/email/send-code',
        json={'new_email': 'other@example.com', 'password': 'test-password-2026'},
    )
    assert change_send.status_code == 503
    assert change_send.json()['code'] == 'email_auth_disabled'

    change_confirm = client.post(
        BASE + '/user/email/confirm',
        json={'new_email': 'other@example.com', 'code': '123456'},
    )
    assert change_confirm.status_code == 503
    assert change_confirm.json()['code'] == 'email_auth_disabled'


def test_login_password_and_case_insensitive_email(app):
    with TestClient(app) as anon:
        ok = anon.post(
            BASE + '/auth/token',
            json={'email': ' OWNER@Example.COM ', 'password': 'test-password-2026'},
        )
        assert ok.status_code == 200
        assert ok.json()['user']['email'] == 'owner@example.com'

        wrong_pw = anon.post(
            BASE + '/auth/token',
            json={'email': 'owner@example.com', 'password': 'wrong-password'},
        )
        assert wrong_pw.status_code == 401
        assert wrong_pw.json()['code'] == 'invalid_credentials'

        username_only = anon.post(
            BASE + '/auth/token',
            json={'email': 'owner', 'password': 'test-password-2026'},
        )
        assert username_only.status_code == 401
        assert username_only.json()['code'] == 'invalid_credentials'

        session_fail = anon.post(
            BASE + '/auth/login',
            json={'email': 'owner', 'password': 'test-password-2026'},
        )
        assert session_fail.status_code == 401
        assert session_fail.json()['code'] == 'invalid_credentials'


def test_login_email_code_flow_and_anti_enumeration(app):
    app.state.settings.email_code_enabled = True
    sent = []
    app.state.send_email = lambda to, subject, body: sent.append((to, subject, body))

    with TestClient(app) as anon:
        unknown = anon.post(
            BASE + '/auth/email-code/send',
            json={'email': 'nobody@example.com', 'purpose': 'login'},
        )
        assert unknown.status_code == 200
        assert len(sent) == 0
        with app.state.sessions() as db:
            assert db.scalar(select(func.count()).select_from(EmailCode)) == 0

        known = anon.post(
            BASE + '/auth/email-code/send',
            json={'email': ' OWNER@Example.COM ', 'purpose': 'login'},
        )
        assert known.status_code == 200
        assert known.json() == unknown.json()
        assert len(sent) == 1
        code = _extract_code(sent[0][2])

        login_ok = anon.post(
            BASE + '/auth/token/code',
            json={'email': 'OWNER@example.com', 'code': code},
        )
        assert login_ok.status_code == 200
        assert login_ok.json()['user']['email'] == 'owner@example.com'

        replay = anon.post(
            BASE + '/auth/token/code',
            json={'email': 'owner@example.com', 'code': code},
        )
        assert replay.status_code == 401
        assert replay.json()['code'] == 'invalid_code'

        with app.state.sessions() as db:
            row = db.scalar(
                select(EmailCode).where(
                    EmailCode.email == 'owner@example.com', EmailCode.purpose == 'login'
                )
            )
            row.created_at = now() - timedelta(seconds=61)
            db.commit()

        sent.clear()
        assert (
            anon.post(
                BASE + '/auth/email-code/send',
                json={'email': 'owner@example.com', 'purpose': 'login'},
            ).status_code
            == 200
        )
        code2 = _extract_code(sent[0][2])
        wrong = '000000' if code2 != '000000' else '999999'
        for _ in range(5):
            attempt = anon.post(
                BASE + '/auth/token/code',
                json={'email': 'owner@example.com', 'code': wrong},
            )
            assert attempt.status_code == 401

        locked = anon.post(
            BASE + '/auth/token/code',
            json={'email': 'owner@example.com', 'code': code2},
        )
        assert locked.status_code == 401
        assert locked.json()['code'] == 'invalid_code'


def test_password_reset_flow_invalidates_sessions(app, client):
    app.state.settings.email_code_enabled = True
    app.state.settings.recovery_enabled = True
    sent = []
    app.state.send_email = lambda to, subject, body: sent.append((to, subject, body))

    with TestClient(app) as browser:
        assert (
            browser.post(
                BASE + '/auth/login',
                json={'email': 'owner@example.com', 'password': 'test-password-2026'},
            ).status_code
            == 200
        )
        assert browser.post(BASE + '/auth/password/request', json={}).status_code == 404
        assert browser.post(BASE + '/auth/password/confirm', json={}).status_code == 404

        send_res = browser.post(
            BASE + '/auth/email-code/send',
            json={'email': 'owner@example.com', 'purpose': 'reset_password'},
        )
        assert send_res.status_code == 200
        code = _extract_code(sent[0][2])

        reset_res = browser.post(
            BASE + '/auth/password/reset',
            json={
                'email': 'OWNER@example.com',
                'code': code,
                'new_password': 'Reset-Password-2026',
            },
        )
        assert reset_res.status_code == 200

        assert client.get(BASE + '/user/me').status_code == 401
        assert browser.get(BASE + '/user/me').status_code == 401
        assert (
            browser.post(
                BASE + '/auth/token/refresh',
                json={'refresh': app.state.tokens['refresh']},
            ).status_code
            == 401
        )
        assert (
            browser.post(
                BASE + '/auth/token',
                json={'email': 'owner@example.com', 'password': 'test-password-2026'},
            ).status_code
            == 401
        )
        assert (
            browser.post(
                BASE + '/auth/token',
                json={'email': 'owner@example.com', 'password': 'Reset-Password-2026'},
            ).status_code
            == 200
        )


def test_patch_user_me_ignores_or_rejects_email_and_change_email_verified_flow(app, client):
    app.state.settings.email_code_enabled = True
    app.state.settings.email_verification_required = True
    sent = []
    app.state.send_email = lambda to, subject, body: sent.append((to, subject, body))

    # Create user B (via no-SMTP register temporarily or direct DB)
    app.state.settings.email_verification_required = False
    with TestClient(app) as anon:
        user_b = anon.post(
            BASE + '/auth/register',
            json={'email': 'userb@example.com', 'password': 'UserB-Password-2026'},
        ).json()
    app.state.settings.email_verification_required = True

    patch_res = client.patch(
        BASE + '/user/me',
        json={'email': 'hijack@example.com', 'display_name': 'Updated Owner'},
    )
    assert patch_res.status_code in (200, 422)
    assert client.get(BASE + '/user/me').json()['email'] == 'owner@example.com'

    assert (
        client.post(
            BASE + '/user/email/send-code',
            json={'new_email': 'newowner@example.com', 'password': 'wrong-password'},
        ).status_code
        == 400
    )
    assert (
        client.post(
            BASE + '/user/email/send-code',
            json={'new_email': 'userb@example.com', 'password': 'test-password-2026'},
        ).status_code
        == 400
    )
    assert (
        client.post(
            BASE + '/user/email/send-code',
            json={'new_email': 'owner@example.com', 'password': 'test-password-2026'},
        ).status_code
        == 400
    )

    send_ok = client.post(
        BASE + '/user/email/send-code',
        json={'new_email': ' NewOwner@Example.COM ', 'password': 'test-password-2026'},
    )
    assert send_ok.status_code == 200
    assert send_ok.json()['cooldown_seconds'] == 60
    assert sent[-1][0] == 'newowner@example.com'
    code = _extract_code(sent[-1][2])

    # User B cannot consume User A's change_email code
    with TestClient(app) as user_b_client:
        user_b_client.headers['Authorization'] = 'Bearer ' + user_b['access']
        hijack = user_b_client.post(
            BASE + '/user/email/confirm',
            json={'new_email': 'newowner@example.com', 'code': code},
        )
        assert hijack.status_code == 400

    confirm_ok = client.post(
        BASE + '/user/email/confirm',
        json={'new_email': ' NewOwner@Example.COM ', 'code': code},
    )
    assert confirm_ok.status_code == 200
    assert confirm_ok.json()['email'] == 'newowner@example.com'

    with app.state.sessions() as db:
        user = db.get(User, app.state.owner_id)
        identity = db.scalar(
            select(Identity).where(
                Identity.user_id == user.id, Identity.identity_type == 'password'
            )
        )
        assert user.email == 'newowner@example.com'
        assert identity.identifier == 'newowner@example.com'

    with TestClient(app) as anon:
        assert (
            anon.post(
                BASE + '/auth/token',
                json={'email': 'owner@example.com', 'password': 'test-password-2026'},
            ).status_code
            == 401
        )
        assert (
            anon.post(
                BASE + '/auth/token',
                json={'email': 'newowner@example.com', 'password': 'test-password-2026'},
            ).status_code
            == 200
        )


def test_change_email_no_smtp_mode(app, client):
    app.state.settings.email_code_enabled = False
    app.state.settings.email_verification_required = False

    bad = client.post(
        BASE + '/user/email/confirm',
        json={'new_email': 'selfhosted-new@example.com', 'password': 'wrong'},
    )
    assert bad.status_code == 400

    ok = client.post(
        BASE + '/user/email/confirm',
        json={'new_email': ' SelfHosted-New@Example.COM ', 'password': 'test-password-2026'},
    )
    assert ok.status_code == 200
    assert ok.json()['email'] == 'selfhosted-new@example.com'

    with app.state.sessions() as db:
        identity = db.scalar(
            select(Identity).where(
                Identity.user_id == app.state.owner_id, Identity.identity_type == 'password'
            )
        )
        assert identity.identifier == 'selfhosted-new@example.com'
        assert identity.is_verified is False


def test_public_comment_never_leaks_registered_user_email(app):
    app.state.settings.public_feed_enabled = True
    app.state.settings.email_code_enabled = False
    app.state.settings.email_verification_required = False
    with TestClient(app) as client:
        reg = client.post(
            BASE + '/auth/register',
            json={'email': 'alice@example.com', 'password': 'Strong-Password-2026'},
        ).json()
        client.headers['Authorization'] = 'Bearer ' + reg['access']
        post = client.post(
            BASE, json={'content': 'public note', 'visibility': 'public'}
        ).json()
        client.post(f"{BASE}/{post['uid']}/comments", json={'content': 'hello public'})

    with TestClient(app) as anon:
        feed = anon.get(BASE + '/public').json()
        assert len(feed['items']) == 1
        preview_author = feed['items'][0]['comment_preview'][0]['user_username']
        assert '@' not in preview_author
        assert 'alice' not in preview_author
        assert re.fullmatch(r'u_[0-9a-f]{12}', preview_author)

        comments = anon.get(f"{BASE}/public/{post['uid']}/comments").json()
        comment_author = comments['items'][0]['user_username']
        assert '@' not in comment_author
        assert 'alice' not in comment_author
        assert re.fullmatch(r'u_[0-9a-f]{12}', comment_author)


def test_cli_init_skips_when_superuser_exists_and_demo_uses_email(app, monkeypatch):
    monkeypatch.setenv('CREATE_DEMO_USER', 'false')
    monkeypatch.setenv('ADMIN_EMAIL', 'first-admin@example.com')
    monkeypatch.setenv('ADMIN_PASSWORD', 'Admin-Password-2026')
    with app.state.sessions() as db:
        cli.initialize(db, app.state.settings)
        monkeypatch.setenv('ADMIN_EMAIL', 'second-admin@example.com')
        cli.initialize(db, app.state.settings)
        admins = list(db.scalars(select(User).where(User.is_superuser.is_(True))))
        assert len(admins) == 1
        assert admins[0].email == 'first-admin@example.com'

        demo = cli.initialize_demo(db, app.state.settings)
        assert demo.email == 'demo@example.com'
        assert demo.username == 'demo'

    with TestClient(app) as anon:
        login = anon.post(
            BASE + '/auth/token',
            json={'email': 'demo@example.com', 'password': 'demo123'},
        )
        assert login.status_code == 200

    # Legacy initial-admin.json keyed by username is accepted cleanly
    cred_dir = app.state.settings.data_dir / 'credentials'
    cred_dir.mkdir(parents=True, exist_ok=True)
    legacy_path = cred_dir / 'initial-admin.json'
    legacy_path.write_text(
        json.dumps({'username': 'admin', 'password': 'legacy-initial-password-2026'}),
        encoding='utf8',
    )
    password, path = cli.initial_credential(app.state.settings, 'admin@example.com')
    assert password == 'legacy-initial-password-2026'
    assert path == legacy_path


def test_admin_login_accepts_email_and_email_is_readonly(app):
    with app.state.sessions() as db:
        user = db.get(User, app.state.owner_id)
        user.is_staff = True
        db.commit()

    with TestClient(app) as browser:
        # Username login must be rejected
        denied = browser.post(
            '/admin/login',
            data={'username': 'owner', 'password': 'test-password-2026'},
            headers={'Origin': 'http://testserver'},
        )
        assert denied.status_code == 400

        ok = browser.post(
            '/admin/login',
            data={'username': 'OWNER@example.com', 'password': 'test-password-2026'},
            headers={'Origin': 'http://testserver'},
        )
        assert ok.status_code == 200
        assert 'login' not in str(ok.url)

        edit_page = browser.get(f'/admin/user/edit/{app.state.owner_id}')
        assert edit_page.status_code == 200
        assert 'name="email"' not in edit_page.text


def test_desktop_exchange_returns_email_and_display_name(app, client):
    verifier = 'v' * 43
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
    )
    redirect = 'http://127.0.0.1:43123/callback'
    code = client.post(
        BASE + '/auth/desktop/authorize',
        json={
            'code_challenge': challenge,
            'code_challenge_method': 'S256',
            'redirect_uri': redirect,
        },
    ).json()['code']
    res = client.post(
        BASE + '/auth/desktop/exchange',
        json={'code': code, 'code_verifier': verifier, 'redirect_uri': redirect},
    )
    assert res.status_code == 200
    body = res.json()
    assert body['email'] == 'owner@example.com'
    assert body['display_name'] == 'Owner'
    assert body['username'] == 'owner'


def test_send_email_rejects_empty_host(monkeypatch):
    monkeypatch.delenv('EMAIL_HOST', raising=False)
    try:
        send_email('alice@example.com', 'Test', 'Body')
    except ValueError as exc:
        assert 'SMTP' in str(exc)
    else:
        raise AssertionError('Expected ValueError when EMAIL_HOST is empty')


def test_settings_default_policy_is_env_driven(monkeypatch, tmp_path):
    monkeypatch.delenv('EMAIL_HOST', raising=False)
    monkeypatch.delenv('EMAIL_AUTH_ENABLED', raising=False)
    monkeypatch.delenv('EMAIL_VERIFICATION_REQUIRED', raising=False)
    monkeypatch.delenv('PASSWORD_RECOVERY_ENABLED', raising=False)
    with patch.dict('os.environ', {}, clear=False):
        s = Settings(data_dir=tmp_path, media_root=tmp_path / 'media', secret_key='test')
        assert s.email_code_enabled is False
        assert s.email_verification_required is False
        assert s.recovery_enabled is False


def test_email_auth_edge_guards_and_error_branches(app, client, monkeypatch):
    from services import security as security_service
    from services.accounts import change_password, validate_password_strength

    # 1. Password length > 128 and empty email branch in validate_password_strength
    validate_password_strength('Strong-Password-2026', '')
    with pytest.raises(APIError) as over_err:
        validate_password_strength('x' * 129, 'a@example.com')
    assert over_err.value.status == 400

    # 2. create_user opaque_username collision retry & exhaustion + verify_user_password edge cases
    with app.state.sessions() as db:
        owner = db.get(User, app.state.owner_id)
        owner.is_active = False
        assert security_service.verify_user_password(db, owner, 'test-password-2026') is False
        owner.is_active = True

        no_pw_user = User(username='no-pw', email='nopw@example.com')
        db.add(no_pw_user)
        db.flush()
        assert security_service.verify_user_password(db, no_pw_user, 'any-password') is False
        with pytest.raises(APIError) as no_pw_err:
            change_password(db, no_pw_user, 'Strong-Password-2026')
        assert no_pw_err.value.status == 400
        db.rollback()

        with monkeypatch.context() as mp:
            candidates = iter(['owner', 'u_retryok1234'])
            mp.setattr(security_service, 'opaque_username', lambda: next(candidates))
            retried = security_service.create_user(
                db, 'retry@example.com', 'Strong-Password-2026'
            )
            assert retried.username == 'u_retryok1234'

            mp.setattr(security_service, 'opaque_username', lambda: 'owner')
            with pytest.raises(RuntimeError, match='无法生成唯一用户标识'):
                security_service.create_user(db, 'exhaust@example.com', 'Strong-Password-2026')
        db.rollback()

    # 3. Route guards: send-code registration_disabled / recovery_disabled, empty inputs, disabled code login
    with TestClient(app) as anon:
        app.state.settings.email_code_enabled = False
        assert (
            anon.post(
                BASE + '/auth/token/code', json={'email': 'owner@example.com', 'code': '123456'}
            ).status_code
            == 503
        )
        assert (
            anon.post(
                BASE + '/auth/password/reset',
                json={'email': 'owner@example.com', 'code': '123456', 'new_password': 'Strong-Password-2026'},
            ).status_code
            == 503
        )

        app.state.settings.email_code_enabled = True
        app.state.settings.email_verification_required = True
        app.state.settings.registration_enabled = False
        assert (
            anon.post(
                BASE + '/auth/email-code/send',
                json={'email': 'a@example.com', 'purpose': 'register'},
            ).status_code
            == 403
        )
        app.state.settings.registration_enabled = True
        app.state.settings.recovery_enabled = False
        assert (
            anon.post(
                BASE + '/auth/email-code/send',
                json={'email': 'owner@example.com', 'purpose': 'reset_password'},
            ).status_code
            == 503
        )
        app.state.settings.recovery_enabled = True

        # Empty code / unknown user on code login & reset
        assert (
            anon.post(
                BASE + '/auth/token/code', json={'email': 'owner@example.com', 'code': '   '}
            ).status_code
            == 401
        )
        assert (
            anon.post(
                BASE + '/auth/token/code', json={'email': 'missing@example.com', 'code': '123456'}
            ).status_code
            == 401
        )
        assert (
            anon.post(
                BASE + '/auth/password/reset',
                json={'email': 'owner@example.com', 'code': '  ', 'new_password': 'Strong-Password-2026'},
            ).status_code
            == 400
        )
        assert (
            anon.post(
                BASE + '/auth/password/reset',
                json={'email': 'missing@example.com', 'code': '123456', 'new_password': 'Strong-Password-2026'},
            ).status_code
            == 400
        )

        # Register empty password and empty code
        assert (
            anon.post(
                BASE + '/auth/register', json={'email': 'new@example.com', 'password': ''}
            ).status_code
            == 400
        )
        assert (
            anon.post(
                BASE + '/auth/register',
                json={'email': 'new@example.com', 'password': 'Strong-Password-2026', 'code': ' '},
            ).status_code
            == 400
        )

    # 4. Change-email error guards (same email, empty code, duplicate email, IntegrityError race)
    assert (
        client.post(
            BASE + '/user/email/confirm',
            json={'new_email': 'owner@example.com', 'code': '123456'},
        ).status_code
        == 400
    )
    assert (
        client.post(
            BASE + '/user/email/confirm',
            json={'new_email': 'different@example.com', 'code': ' '},
        ).status_code
        == 400
    )

    # Create a second user so we can test email conflict during confirm
    app.state.settings.email_verification_required = False
    with TestClient(app) as anon:
        anon.post(
            BASE + '/auth/register',
            json={'email': 'taken@example.com', 'password': 'Strong-Password-2026'},
        )
    assert (
        client.post(
            BASE + '/user/email/confirm',
            json={'new_email': 'taken@example.com', 'password': 'test-password-2026'},
        ).status_code
        == 400
    )

    # Simulate concurrent IntegrityError on register and confirm_change_email commits
    from sqlalchemy.exc import IntegrityError as SAIntegrityError
    from sqlalchemy.orm import Session

    original_commit = Session.commit
    with patch.object(
        Session,
        'commit',
        side_effect=SAIntegrityError('INSERT', {}, Exception('unique')),
    ):
        with TestClient(app) as anon:
            res = anon.post(
                BASE + '/auth/register',
                json={'email': 'race@example.com', 'password': 'Strong-Password-2026'},
            )
            assert res.status_code == 400
            assert res.json()['code'] == 'email_already_exists'
        res_confirm = client.post(
            BASE + '/user/email/confirm',
            json={'new_email': 'race2@example.com', 'password': 'test-password-2026'},
        )
        assert res_confirm.status_code == 400
        assert res_confirm.json()['code'] == 'email_already_exists'
    assert Session.commit is original_commit

    # Delete account also cleans up EmailCode rows bound to user email or user_id
    app.state.settings.email_code_enabled = True
    app.state.send_email = lambda *_: None
    assert (
        client.post(
            BASE + '/user/email/send-code',
            json={'new_email': 'pending-delete@example.com', 'password': 'test-password-2026'},
        ).status_code
        == 200
    )
    assert (
        client.post(
            BASE + '/user/delete-account',
            json={'password': 'test-password-2026'},
        ).status_code
        == 200
    )
    with app.state.sessions() as db:
        assert db.scalar(select(EmailCode).where(EmailCode.user_id == app.state.owner_id)) is None


def test_email_code_helper_guards(app):
    from services.email_codes import (
        default_display_name,
        issue_email_code,
        normalize_email,
        render_verification_email,
    )

    assert normalize_email(None) == ''
    assert default_display_name(None) == ''
    with pytest.raises(ValueError, match='Unsupported'):
        render_verification_email('unknown', '123456')
    with app.state.sessions() as db:
        with pytest.raises(ValueError, match='Unsupported'):
            issue_email_code(db, app.state.settings, email='a@example.com', purpose='unknown')


