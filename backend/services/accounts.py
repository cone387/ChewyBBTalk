import logging
import os
import smtplib
from email.message import EmailMessage
from urllib.parse import urlsplit

from sqlalchemy import delete, select

from backups.service import delete_user_backups
from core.errors import fail
from models import (
    Attachment,
    BBTalk,
    Comment,
    DesktopAuthorization,
    Identity,
    PasswordRecovery,
    RecordTag,
    RefreshToken,
    RevokedToken,
    SessionToken,
    StorageConfig,
    SubmissionReceipt,
    Tag,
    WelcomeSettings,
)
from services.security import hash_password
from storage.backends import Store
from storage.service import config_values, store_for

logger = logging.getLogger(__name__)
WEAK_PASSWORDS = {
    'password',
    'password123',
    '12345678',
    'qwerty123',
    'admin123',
    '123456789',
    'abc12345',
}


def user_data(user):
    return {
        key: getattr(user, key)
        for key in (
            'id',
            'username',
            'email',
            'display_name',
            'avatar',
            'bio',
            'is_staff',
            'create_time',
            'last_login',
        )
    }


def prepare_user_cleanup(db, user, settings):
    """Collect physical attachment stores and backup info before DB rows are deleted."""
    user_id = user.id
    configs = {}
    for cfg in db.scalars(select(StorageConfig).where(StorageConfig.user_id == user_id)):
        if cfg.storage_type == 'local':
            configs[str(cfg.id)] = Store(settings)
        elif cfg.is_s3_configured:
            try:
                configs[str(cfg.id)] = Store(settings, config_values(cfg, settings))
            except Exception as exc:
                logger.warning(
                    'Skipping unreadable S3 storage config during account cleanup (user_id=%s, config_id=%s, error=%s)',
                    user_id,
                    cfg.id,
                    type(exc).__name__,
                )
    default_store = store_for(db, settings, None, user_id)
    attachments = []
    for item in db.scalars(select(Attachment).where(Attachment.owner_id == str(user_id))):
        if item.storage_config_id:
            target = configs.get(str(item.storage_config_id))
            if target is not None:
                attachments.append((target, item.storage_path))
        else:
            attachments.append((default_store, item.storage_path))
    return {'user_id': user_id, 'settings': settings, 'attachments': attachments}


def execute_user_cleanup(plan):
    """Delete physical attachment objects and server backup directory after DB commit."""
    user_id = plan['user_id']
    for store, storage_path in plan['attachments']:
        try:
            store.delete(storage_path)
        except Exception as exc:
            logger.warning(
                'Failed to delete %s attachment during account deletion (user_id=%s, error=%s)',
                's3' if store.cloud else 'local',
                user_id,
                type(exc).__name__,
            )
    try:
        delete_user_backups(user_id, plan['settings'])
    except Exception as exc:
        logger.warning(
            'Failed to delete backup directory during account deletion (user_id=%s, error=%s)',
            user_id,
            type(exc).__name__,
        )


def delete_user(db, user):
    records = select(BBTalk.id).where(BBTalk.user_id == user.id)
    tags = select(Tag.id).where(Tag.user_id == user.id)
    db.execute(
        delete(RecordTag).where(RecordTag.bbtalk_id.in_(records) | RecordTag.tag_id.in_(tags))
    )
    db.execute(delete(Comment).where((Comment.user_id == user.id) | Comment.bbtalk_id.in_(records)))
    db.execute(
        delete(RevokedToken).where(
            RevokedToken.token_id.in_(
                select(RefreshToken.id).where(RefreshToken.user_id == user.id)
            )
        )
    )
    for model in (
        WelcomeSettings,
        SessionToken,
        DesktopAuthorization,
        PasswordRecovery,
        RefreshToken,
        SubmissionReceipt,
        Identity,
        StorageConfig,
        Tag,
        BBTalk,
    ):
        db.execute(delete(model).where(model.user_id == user.id))
    db.execute(delete(Attachment).where(Attachment.owner_id == str(user.id)))
    db.delete(user)


def validate_password_strength(password, username=''):
    if len(password) < 8:
        fail(400, '密码长度至少需要 8 位')
    if password.isdecimal():
        fail(400, '密码不能为纯数字，请使用至少 8 位的复杂密码')
    if password.casefold() in WEAK_PASSWORDS:
        fail(400, '密码过于简单，请使用至少 8 位的复杂密码')
    if username and password.casefold() == username.casefold():
        fail(400, '密码不能与用户名相同')


def change_password(db, user, password):
    validate_password_strength(password, user.username)
    identity = db.scalar(
        select(Identity)
        .where(Identity.user_id == user.id, Identity.identity_type == 'password')
        .with_for_update()
    )
    if not identity:
        fail(400, '此账号未设置密码身份')
    identity.credential = hash_password(password)
    user.credential_version += 1
    for model in (PasswordRecovery, DesktopAuthorization, SessionToken):
        db.execute(delete(model).where(model.user_id == user.id))


def send_recovery_email(email, code):
    message = EmailMessage()
    message['Subject'] = 'BBTalk 密码找回'
    message['From'] = os.getenv('DEFAULT_FROM_EMAIL', 'noreply@example.invalid')
    message['To'] = email
    message.set_content(
        f'请在 App 的“找回密码”中粘贴以下恢复码：\n\n{code}\n\n恢复码 15 分钟内有效，仅可使用一次。请勿转发。'
    )
    from core.config import boolean

    constructor = smtplib.SMTP_SSL if boolean('EMAIL_USE_SSL') else smtplib.SMTP
    with constructor(
        os.getenv('EMAIL_HOST', ''), int(os.getenv('EMAIL_PORT', '587')), timeout=10
    ) as server:
        if boolean('EMAIL_USE_TLS', True) and not boolean('EMAIL_USE_SSL'):
            server.starttls()
        if username := os.getenv('EMAIL_HOST_USER'):
            server.login(username, os.getenv('EMAIL_HOST_PASSWORD', ''))
        server.send_message(message)


def valid_redirect(value):
    try:
        url = urlsplit(value)
        return (
            url.scheme == 'http'
            and url.hostname == '127.0.0.1'
            and url.port
            and 1024 <= url.port <= 65535
            and url.path == '/callback'
            and not (url.query or url.fragment or url.username or url.password)
        )
    except (ValueError, TypeError, AttributeError):
        return False
