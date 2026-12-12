"""Email normalization, validation, SMTP delivery, and DB-backed 6-digit verification codes."""

import hashlib
import hmac
import logging
import math
import os
import re
import secrets
import smtplib
from datetime import timedelta
from email.message import EmailMessage
from email.utils import formataddr, parseaddr

from sqlalchemy import delete, select, update

from core.config import Settings, boolean
from core.errors import APIError, fail
from models import EmailCode, now

logger = logging.getLogger(__name__)

EMAIL_CODE_TTL_SECONDS = 600
EMAIL_CODE_COOLDOWN_SECONDS = 60
EMAIL_CODE_MAX_ATTEMPTS = 5

PURPOSE_LABELS = {
    'register': '注册验证码',
    'login': '登录验证码',
    'reset_password': '重置密码验证码',
    'change_email': '更换邮箱验证码',
}

_LOCAL_RE = re.compile(r"^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$")
_LABEL_RE = re.compile(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$')


def normalize_email(value: str) -> str:
    """Trim whitespace and lowercase an email string."""
    if not isinstance(value, str):
        return ''
    return value.strip().lower()


def validate_email(value: str) -> str:
    """Normalize and validate an email address, raising APIError(400) when invalid."""
    email = normalize_email(value)
    if (
        not (3 <= len(email) <= 254)
        or not all(33 <= ord(ch) <= 126 for ch in email)
        or email.count('@') != 1
    ):
        fail(400, '请输入有效的邮箱地址', code='invalid_email')
    local, domain = email.split('@', 1)
    if not (1 <= len(local) <= 64) or not _LOCAL_RE.fullmatch(local):
        fail(400, '请输入有效的邮箱地址', code='invalid_email')
    if '.' not in domain or len(domain) > 253:
        fail(400, '请输入有效的邮箱地址', code='invalid_email')
    labels = domain.split('.')
    if any(not _LABEL_RE.fullmatch(label) for label in labels):
        fail(400, '请输入有效的邮箱地址', code='invalid_email')
    if not any(ch.isalpha() for ch in labels[-1]):
        fail(400, '请输入有效的邮箱地址', code='invalid_email')
    return email


def opaque_username() -> str:
    """Return an opaque internal username handle containing no email fragments."""
    return 'u_' + secrets.token_hex(6)


def default_display_name(email: str) -> str:
    """Derive a default display name from the local part before '@', truncated to 150 chars."""
    if not isinstance(email, str):
        return ''
    cleaned = email.strip()
    local = cleaned.split('@', 1)[0] if '@' in cleaned else cleaned
    return local[:150]


def hash_email_code(settings: Settings, purpose: str, email: str, code: str) -> str:
    """Compute keyed HMAC-SHA256 hex digest for a verification code."""
    normalized = normalize_email(email)
    key = settings.secret_key.encode('utf-8')
    message = f'{purpose}:{normalized}:{code}'.encode('utf-8')
    return hmac.new(key, message, hashlib.sha256).hexdigest()


def render_verification_email(purpose: str, code: str) -> tuple[str, str]:
    """Return distinct Chinese subject and body for the given verification code purpose."""
    label = PURPOSE_LABELS.get(purpose)
    if not label:
        raise ValueError(f'Unsupported email code purpose: {purpose!r}')
    subject = f'BBTalk {label}'
    body = (
        f'你的 BBTalk {label}是：{code}\n\n'
        '验证码 10 分钟内有效，仅可使用一次。请勿转发；如非本人操作，请忽略此邮件。'
    )
    return subject, body


def format_sender_address(raw_from: str | None) -> str:
    """Ensure outgoing emails show BBTalk as sender display name when bare address is configured."""
    raw = (raw_from or '').strip() or 'noreply@example.invalid'
    display_name, address = parseaddr(raw)
    if display_name:
        return raw
    return formataddr(('BBTalk', address or raw))


def send_email(to_email: str, subject: str, body: str) -> None:
    """Deliver a plain-text email via configured SMTP settings."""
    host = os.getenv('EMAIL_HOST', '').strip()
    if not host:
        raise ValueError('SMTP host is not configured')
    message = EmailMessage()
    message['Subject'] = subject
    message['From'] = format_sender_address(os.getenv('DEFAULT_FROM_EMAIL'))
    message['To'] = to_email
    message.set_content(body)
    port = int(os.getenv('EMAIL_PORT') or '587')
    use_ssl = boolean('EMAIL_USE_SSL')
    use_tls = boolean('EMAIL_USE_TLS', True)
    constructor = smtplib.SMTP_SSL if use_ssl else smtplib.SMTP
    with constructor(host, port, timeout=10) as server:
        if use_tls and not use_ssl:
            server.starttls()
        if username := os.getenv('EMAIL_HOST_USER'):
            server.login(username, os.getenv('EMAIL_HOST_PASSWORD', ''))
        server.send_message(message)


def issue_email_code(
    db,
    settings: Settings,
    *,
    email: str,
    purpose: str,
    user_id: int | None = None,
    sender=None,
) -> tuple[EmailCode, str]:
    """Enforce 60s cooldown, persist hashed 6-digit code, invalidate prior codes, and send email."""
    if purpose not in PURPOSE_LABELS:
        raise ValueError(f'Unsupported email code purpose: {purpose!r}')
    normalized_email = validate_email(email)
    current = now()

    latest = db.scalar(
        select(EmailCode)
        .where(EmailCode.email == normalized_email, EmailCode.purpose == purpose)
        .order_by(EmailCode.created_at.desc(), EmailCode.id.desc())
        .limit(1)
    )
    if latest is not None:
        elapsed = (current - latest.created_at).total_seconds()
        if elapsed < EMAIL_CODE_COOLDOWN_SECONDS:
            wait = max(
                1,
                min(
                    EMAIL_CODE_COOLDOWN_SECONDS,
                    math.ceil(EMAIL_CODE_COOLDOWN_SECONDS - max(0.0, elapsed)),
                ),
            )
            raise APIError(
                429,
                {
                    'error': f'发送过于频繁，请 {wait} 秒后重试',
                    'code': 'rate_limited',
                    'retry_after': wait,
                },
                {'Retry-After': str(wait)},
            )

    db.execute(delete(EmailCode).where(EmailCode.expires_at <= current))
    db.execute(
        update(EmailCode)
        .where(
            EmailCode.email == normalized_email,
            EmailCode.purpose == purpose,
            EmailCode.consumed_at.is_(None),
        )
        .values(consumed_at=current)
    )

    code = f'{secrets.randbelow(1_000_000):06d}'
    row = EmailCode(
        email=normalized_email,
        purpose=purpose,
        user_id=user_id,
        code_hash=hash_email_code(settings, purpose, normalized_email, code),
        attempts=0,
        max_attempts=EMAIL_CODE_MAX_ATTEMPTS,
        created_at=current,
        expires_at=current + timedelta(seconds=EMAIL_CODE_TTL_SECONDS),
    )
    db.add(row)
    db.commit()
    row_id = row.id

    subject, body = render_verification_email(purpose, code)
    deliver = sender or send_email
    try:
        deliver(normalized_email, subject, body)
    except Exception as exc:
        logger.warning(
            'Email code delivery failed (purpose=%s, error=%s)',
            purpose,
            type(exc).__name__,
        )
        db.execute(delete(EmailCode).where(EmailCode.id == row_id))
        db.commit()
        fail(503, '邮件发送失败，请稍后重试', code='email_delivery_failed')
    return row, code


def verify_and_consume_email_code(
    db,
    settings: Settings,
    *,
    email: str,
    purpose: str,
    code: str,
    user_id: int | None = None,
    error_status: int = 400,
    error_code: str = 'invalid_code',
    error_message: str = '验证码无效或已过期',
) -> EmailCode:
    """Verify and consume the latest active code, persisting failed attempt increments."""
    normalized_email = normalize_email(email)
    submitted_code = code.strip() if isinstance(code, str) else ''
    current = now()

    conditions = [
        EmailCode.email == normalized_email,
        EmailCode.purpose == purpose,
        EmailCode.consumed_at.is_(None),
        EmailCode.expires_at > current,
    ]
    if user_id is not None:
        conditions.append(EmailCode.user_id == user_id)

    row = db.scalar(
        select(EmailCode)
        .where(*conditions)
        .order_by(EmailCode.created_at.desc(), EmailCode.id.desc())
        .limit(1)
        .with_for_update()
    )
    if row is None or row.attempts >= row.max_attempts:
        fail(error_status, error_message, code=error_code)

    expected_hash = hash_email_code(settings, purpose, normalized_email, submitted_code)
    if not hmac.compare_digest(expected_hash, row.code_hash):
        row.attempts += 1
        # Commit failed attempts before raising so errors cannot roll back guess limits.
        db.commit()
        fail(error_status, error_message, code=error_code)

    row.consumed_at = current
    db.flush()
    return row
