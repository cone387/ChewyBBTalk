import re
from datetime import timedelta
from unittest.mock import patch

import pytest
from sqlalchemy import select

from core.config import Settings
from core.errors import APIError
from database.session import database
from database.upgrade import upgrade
from models import EmailCode, User, now
from services.email_codes import (
    default_display_name,
    hash_email_code,
    issue_email_code,
    normalize_email,
    opaque_username,
    render_verification_email,
    send_email,
    validate_email,
    verify_and_consume_email_code,
)


def _clear_email_env(monkeypatch):
    for key in (
        'EMAIL_HOST',
        'EMAIL_AUTH_ENABLED',
        'EMAIL_VERIFICATION_REQUIRED',
        'PASSWORD_RECOVERY_ENABLED',
        'AUTH_EMAIL_CODE_RATE',
    ):
        monkeypatch.delenv(key, raising=False)


def test_normalize_and_validate_email():
    assert normalize_email(' Alice@Example.COM ') == 'alice@example.com'
    assert validate_email(' Alice@Example.COM ') == 'alice@example.com'
    assert validate_email('1183008540@QQ.COM') == '1183008540@qq.com'
    assert validate_email('alice+tag_1.ok@sub.example.com') == 'alice+tag_1.ok@sub.example.com'

    invalid_values = [
        '',
        '   ',
        'not-an-email',
        'a@b',
        'a b@example.com',
        'a@@b.com',
        '.@example.com',
        '.alice@example.com',
        'alice.@example.com',
        'alice..bob@example.com',
        'a@example..com',
        'a@.example.com',
        'a@example.com.',
        'a@-example.com',
        'a@example-.com',
        'a@123.456',
        'a' * 65 + '@example.com',
        'a' * 64 + '@' + 'b' * 187 + '.com',  # 256 chars (> 254)
    ]
    for raw in invalid_values:
        with pytest.raises(APIError) as raised:
            validate_email(raw)
        assert raised.value.status == 400


def test_opaque_username_has_no_email_and_is_unique():
    generated = [opaque_username() for _ in range(50)]
    assert len(set(generated)) == 50
    for item in generated:
        assert re.fullmatch(r'u_[0-9a-f]{12}', item)
        assert '@' not in item

    assert default_display_name('alice@example.com') == 'alice'
    assert default_display_name('a' * 200 + '@example.com') == 'a' * 150


def test_settings_email_modes(monkeypatch, tmp_path):
    base_kwargs = {'data_dir': tmp_path, 'media_root': tmp_path / 'media', 'secret_key': 'test'}

    _clear_email_env(monkeypatch)
    s1 = Settings(**base_kwargs)
    assert s1.email_code_enabled is False
    assert s1.email_verification_required is False
    assert s1.recovery_enabled is False
    assert s1.email_code_rate == '10/minute'

    _clear_email_env(monkeypatch)
    monkeypatch.setenv('EMAIL_HOST', 'smtp.example.com')
    s2 = Settings(**base_kwargs)
    assert s2.email_code_enabled is True
    assert s2.email_verification_required is True
    assert s2.recovery_enabled is True

    _clear_email_env(monkeypatch)
    monkeypatch.setenv('EMAIL_VERIFICATION_REQUIRED', 'true')
    s3 = Settings(**base_kwargs)
    assert s3.email_code_enabled is False
    assert s3.email_verification_required is True
    assert s3.recovery_enabled is False

    _clear_email_env(monkeypatch)
    monkeypatch.setenv('EMAIL_HOST', 'smtp.example.com')
    monkeypatch.setenv('EMAIL_VERIFICATION_REQUIRED', 'false')
    s4 = Settings(**base_kwargs)
    assert s4.email_code_enabled is True
    assert s4.email_verification_required is False
    assert s4.recovery_enabled is True

    _clear_email_env(monkeypatch)
    monkeypatch.setenv('EMAIL_AUTH_ENABLED', 'true')
    monkeypatch.setenv('PASSWORD_RECOVERY_ENABLED', 'false')
    monkeypatch.setenv('AUTH_EMAIL_CODE_RATE', '20/minute')
    s5 = Settings(**base_kwargs)
    assert s5.email_code_enabled is True
    assert s5.email_verification_required is True
    assert s5.recovery_enabled is False
    assert s5.email_code_rate == '20/minute'


def test_render_verification_email_and_send_email(monkeypatch):
    rendered = {
        p: render_verification_email(p, '123456')
        for p in ('register', 'login', 'reset_password', 'change_email')
    }
    subjects = {subject for subject, _ in rendered.values()}
    assert len(subjects) == 4
    for subject, body in rendered.values():
        assert '123456' in body
        assert '10 分钟' in body
        assert subject

    monkeypatch.setenv('EMAIL_HOST', 'smtp.example.com')
    monkeypatch.setenv('EMAIL_PORT', '587')
    monkeypatch.setenv('EMAIL_HOST_USER', 'mailer')
    monkeypatch.setenv('EMAIL_HOST_PASSWORD', 'secret')
    monkeypatch.setenv('EMAIL_USE_SSL', 'false')
    monkeypatch.setenv('EMAIL_USE_TLS', 'true')
    with patch('services.email_codes.smtplib.SMTP') as smtp:
        send_email('alice@example.com', 'Subject', 'Body 123456')
        server = smtp.return_value.__enter__.return_value
        server.starttls.assert_called_once()
        server.login.assert_called_once_with('mailer', 'secret')
        msg = server.send_message.call_args.args[0]
        assert msg['To'] == 'alice@example.com'
        assert msg['Subject'] == 'Subject'

    monkeypatch.setenv('EMAIL_USE_SSL', 'true')
    monkeypatch.delenv('EMAIL_HOST_USER', raising=False)
    with patch('services.email_codes.smtplib.SMTP_SSL') as smtp_ssl:
        send_email('alice@example.com', 'SSL Subject', 'Body 123456')
        server = smtp_ssl.return_value.__enter__.return_value
        server.starttls.assert_not_called()
        server.login.assert_not_called()


def test_issue_and_verify_email_code_lifecycle(tmp_path):
    settings = Settings(
        data_dir=tmp_path,
        media_root=tmp_path / 'media',
        database_url='sqlite:///' + (tmp_path / 'codes.sqlite3').as_posix(),
        secret_key='unit-test-secret-key',
    )
    engine, sessions = database(settings)
    try:
        upgrade(engine)
        with sessions() as db:
            db.add(User(id=1, username='u_one', email='one@example.com'))
            db.add(User(id=2, username='u_two', email='two@example.com'))
            db.commit()

        sent = []

        def fake_sender(to_email, subject, body):
            sent.append((to_email, subject, body))

        # 1. Issue 6-digit code, verify HMAC storage and cooldown 429
        with sessions() as db:
            row, code = issue_email_code(
                db,
                settings,
                email=' Alice@Example.COM ',
                purpose='register',
                sender=fake_sender,
            )
            assert re.fullmatch(r'\d{6}', code)
            assert row.email == 'alice@example.com'
            assert row.code_hash != code
            assert row.code_hash == hash_email_code(settings, 'register', 'alice@example.com', code)
            assert len(sent) == 1
            assert sent[0][0] == 'alice@example.com'
            assert code in sent[0][2]

            with pytest.raises(APIError) as cooldown_err:
                issue_email_code(
                    db,
                    settings,
                    email='alice@example.com',
                    purpose='register',
                    sender=fake_sender,
                )
            assert cooldown_err.value.status == 429
            assert cooldown_err.value.data['code'] == 'rate_limited'
            assert 1 <= cooldown_err.value.data['retry_after'] <= 60
            assert cooldown_err.value.headers['Retry-After'] == str(
                cooldown_err.value.data['retry_after']
            )

        # 2. Verify succeeds once and fails on replay
        with sessions() as db:
            consumed = verify_and_consume_email_code(
                db, settings, email='ALICE@EXAMPLE.COM', purpose='register', code=code
            )
            assert consumed.consumed_at is not None
            db.commit()

        with sessions() as db:
            with pytest.raises(APIError) as replay_err:
                verify_and_consume_email_code(
                    db, settings, email='alice@example.com', purpose='register', code=code
                )
            assert replay_err.value.status == 400
            assert replay_err.value.data['code'] == 'invalid_code'

        # 3. 5 wrong guesses persist attempts across sessions and lock out 6th attempt
        with sessions() as db:
            row2, code2 = issue_email_code(
                db,
                settings,
                email='bob@example.com',
                purpose='login',
                user_id=1,
                sender=fake_sender,
            )
            row2_id = row2.id

        wrong = '000000' if code2 != '000000' else '999999'
        for expected_attempts in range(1, 6):
            with sessions() as db:
                with pytest.raises(APIError) as wrong_err:
                    verify_and_consume_email_code(
                        db,
                        settings,
                        email='bob@example.com',
                        purpose='login',
                        code=wrong,
                        user_id=1,
                        error_status=401,
                    )
                assert wrong_err.value.status == 401
            with sessions() as check_db:
                assert check_db.get(EmailCode, row2_id).attempts == expected_attempts

        with sessions() as db:
            with pytest.raises(APIError):
                verify_and_consume_email_code(
                    db,
                    settings,
                    email='bob@example.com',
                    purpose='login',
                    code=code2,
                    user_id=1,
                )
            assert db.get(EmailCode, row2_id).attempts == 5

        # 4. Issuing a second code after cooldown invalidates the first code
        with sessions() as db:
            first_row, first_code = issue_email_code(
                db,
                settings,
                email='carol@example.com',
                purpose='reset_password',
                user_id=1,
                sender=fake_sender,
            )
            first_row.created_at = now() - timedelta(seconds=61)
            db.commit()

            second_row, second_code = issue_email_code(
                db,
                settings,
                email='carol@example.com',
                purpose='reset_password',
                user_id=1,
                sender=fake_sender,
            )
            assert second_row.id != first_row.id

        with sessions() as db:
            with pytest.raises(APIError):
                verify_and_consume_email_code(
                    db,
                    settings,
                    email='carol@example.com',
                    purpose='reset_password',
                    code=first_code,
                    user_id=1,
                )

        # 5. user_id scoping: issued with user_id=1 cannot be consumed with user_id=2
        with sessions() as db:
            with pytest.raises(APIError):
                verify_and_consume_email_code(
                    db,
                    settings,
                    email='carol@example.com',
                    purpose='reset_password',
                    code=second_code,
                    user_id=2,
                )
            ok = verify_and_consume_email_code(
                db,
                settings,
                email='carol@example.com',
                purpose='reset_password',
                code=second_code,
                user_id=1,
            )
            assert ok.consumed_at is not None
            db.commit()

        # 6. Expired code cannot be verified
        with sessions() as db:
            exp_row, exp_code = issue_email_code(
                db,
                settings,
                email='eve@example.com',
                purpose='register',
                sender=fake_sender,
            )
            exp_row.expires_at = now() - timedelta(seconds=1)
            db.commit()

        with sessions() as db:
            with pytest.raises(APIError) as exp_err:
                verify_and_consume_email_code(
                    db, settings, email='eve@example.com', purpose='register', code=exp_code
                )
            assert exp_err.value.status == 400
            assert exp_err.value.data['code'] == 'invalid_code'

        # 7. SMTP failure deletes the persisted row and raises 503 email_delivery_failed
        def failing_sender(to_email, subject, body):
            raise OSError('smtp unreachable')

        with sessions() as db:
            with pytest.raises(APIError) as smtp_err:
                issue_email_code(
                    db,
                    settings,
                    email='dave@example.com',
                    purpose='register',
                    sender=failing_sender,
                )
            assert smtp_err.value.status == 503
            assert smtp_err.value.data['code'] == 'email_delivery_failed'

        with sessions() as db:
            assert (
                db.scalar(select(EmailCode).where(EmailCode.email == 'dave@example.com')) is None
            )
    finally:
        engine.dispose()


def test_format_sender_address_defaults_display_name_to_bbtalk(monkeypatch):
    from services.email_codes import format_sender_address, send_email

    assert format_sender_address('noreply@bbtalk.space') == 'BBTalk <noreply@bbtalk.space>'
    assert format_sender_address('  noreply@bbtalk.space  ') == 'BBTalk <noreply@bbtalk.space>'
    assert format_sender_address('') == 'BBTalk <noreply@example.invalid>'
    assert format_sender_address('CustomApp <hi@example.com>') == 'CustomApp <hi@example.com>'

    sent = []

    class FakeSMTP:
        def __init__(self, host, port, timeout=10):
            self.host, self.port = host, port

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def starttls(self):
            pass

        def login(self, user, password):
            pass

        def send_message(self, msg):
            sent.append(msg)

    monkeypatch.setenv('EMAIL_HOST', 'smtp.example.com')
    monkeypatch.setenv('EMAIL_PORT', '465')
    monkeypatch.setenv('EMAIL_USE_SSL', 'true')
    monkeypatch.setenv('DEFAULT_FROM_EMAIL', 'noreply@bbtalk.space')
    monkeypatch.setattr('services.email_codes.smtplib.SMTP_SSL', FakeSMTP)

    send_email('user@example.com', 'BBTalk 登录验证码', '你的验证码是 123456')
    assert len(sent) == 1
    assert sent[0]['From'] == 'BBTalk <noreply@bbtalk.space>'
    assert sent[0]['To'] == 'user@example.com'
