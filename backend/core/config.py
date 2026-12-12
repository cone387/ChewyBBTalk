"""Environment configuration shared by HTTP, CLI and migrations."""

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from zoneinfo import ZoneInfo

from core.environment import BACKEND_DIR, ROOT_DIR


def default_runtime_root():
    """Keep local runtime data outside the application source directories."""
    return BACKEND_DIR / 'var'


def boolean(name, default=False):
    return os.getenv(name, str(default)).lower() in {'1', 'true', 'yes'}


def optional_boolean(name: str) -> bool | None:
    value = os.getenv(name)
    if value is None or value.strip() == '':
        return None
    return value.strip().lower() in {'1', 'true', 'yes'}


def default_email_code_enabled() -> bool:
    return bool(os.getenv('EMAIL_HOST', '').strip()) or boolean('EMAIL_AUTH_ENABLED')


def runtime_path(value):
    path = Path(value)
    return (path if path.is_absolute() else ROOT_DIR / path).resolve()


def secret_key(directory):
    if value := os.getenv('SECRET_KEY'):
        return value
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / '.secret_key'
    try:
        with path.open('x', encoding='utf8') as output:
            value = secrets.token_urlsafe(48)
            output.write(value)
        path.chmod(0o600)
        return value
    except FileExistsError:
        value = path.read_text(encoding='utf8').strip()
        if not value:
            raise RuntimeError('SECRET_KEY 文件为空')
        return value


@dataclass
class Settings:
    data_dir: Path = field(
        default_factory=lambda: Path(os.getenv('DATA_DIR') or default_runtime_root() / 'data')
    )
    database_url: str = field(
        default_factory=lambda: os.getenv('DATABASE_URL') or 'sqlite:///db.sqlite3'
    )
    secret_key: str = ''
    media_root: Path = field(
        default_factory=lambda: Path(os.getenv('MEDIA_ROOT') or default_runtime_root() / 'media')
    )
    debug: bool = field(default_factory=lambda: boolean('DEBUG', True))
    allowed_hosts: list[str] = field(
        default_factory=lambda: os.getenv('ALLOWED_HOSTS', '*').split(',')
    )
    cors_origins: list[str] = field(
        default_factory=lambda: os.getenv(
            'CORS_ALLOWED_ORIGINS',
            'http://localhost:4010,http://localhost:3000,http://localhost:8081,http://127.0.0.1:4010,http://127.0.0.1:8081',
        ).split(',')
    )
    cors_all: bool = field(default_factory=lambda: boolean('CORS_ORIGIN_ALLOW_ALL'))
    cors_credentials: bool = field(default_factory=lambda: boolean('CORS_ALLOW_CREDENTIALS', True))
    registration_enabled: bool = field(default_factory=lambda: boolean('REGISTRATION_ENABLED'))
    email_code_enabled: bool = field(default_factory=default_email_code_enabled)
    email_verification_required: bool = field(default=None)
    recovery_enabled: bool = field(default=None)
    email_code_rate: str = field(
        default_factory=lambda: os.getenv('AUTH_EMAIL_CODE_RATE', '10/minute')
    )
    login_rate: str = field(default_factory=lambda: os.getenv('AUTH_LOGIN_RATE', '30/minute'))
    registration_rate: str = field(
        default_factory=lambda: os.getenv('AUTH_REGISTRATION_RATE', '5/minute')
    )
    refresh_rate: str = field(default_factory=lambda: os.getenv('AUTH_REFRESH_RATE', '120/minute'))
    recovery_rate: str = field(
        default_factory=lambda: os.getenv('PASSWORD_RECOVERY_RATE', '5/minute')
    )
    max_file_size: int = field(
        default_factory=lambda: int(os.getenv('ATTACHMENT_MAX_FILE_SIZE', 10 * 1024 * 1024))
    )
    max_import_size: int = field(
        default_factory=lambda: int(os.getenv('IMPORT_MAX_FILE_SIZE', 512 * 1024 * 1024))
    )
    allow_svg_upload: bool = field(default_factory=lambda: boolean('ALLOW_SVG_UPLOAD', False))
    s3_allow_private_endpoints: bool = field(
        default_factory=lambda: boolean('S3_ALLOW_PRIVATE_ENDPOINTS', False)
    )
    s3_allow_http_endpoint: bool = field(
        default_factory=lambda: boolean('S3_ALLOW_HTTP_ENDPOINT', False)
    )
    user_custom_s3_enabled: bool = field(
        default_factory=lambda: boolean('USER_CUSTOM_S3_ENABLED', True)
    )
    public_feed_enabled: bool = field(
        default_factory=lambda: boolean('PUBLIC_FEED_ENABLED', False)
    )
    user_storage_quota_bytes: int = field(
        default_factory=lambda: int(os.getenv('USER_STORAGE_QUOTA_BYTES', 0))
    )
    timezone: ZoneInfo = field(
        default_factory=lambda: ZoneInfo(os.getenv('TIME_ZONE', 'Asia/Shanghai'))
    )
    cookie_secure: bool = field(default_factory=lambda: boolean('SESSION_COOKIE_SECURE'))

    def __post_init__(self):
        if self.email_verification_required is None:
            explicit_verification = optional_boolean('EMAIL_VERIFICATION_REQUIRED')
            self.email_verification_required = (
                explicit_verification
                if explicit_verification is not None
                else self.email_code_enabled
            )
        if self.recovery_enabled is None:
            explicit_recovery = optional_boolean('PASSWORD_RECOVERY_ENABLED')
            self.recovery_enabled = (
                False if explicit_recovery is False else self.email_code_enabled
            )
        self.data_dir = runtime_path(self.data_dir)
        self.media_root = runtime_path(self.media_root)
        self.secret_key = self.secret_key or secret_key(self.data_dir)
        if self.database_url.startswith('sqlite:///'):
            value = self.database_url[len('sqlite:///') :]
            if value != ':memory:':
                path = Path(value)
                if not path.is_absolute():
                    path = default_runtime_root() / path
                self.database_url = 'sqlite:///' + path.resolve().as_posix()
        elif self.database_url.startswith(('postgres://', 'postgresql://')):
            # Choose the installed driver explicitly; SQLAlchemy's default may
            # change between releases (psycopg2 versus psycopg).
            self.database_url = 'postgresql+psycopg2://' + self.database_url.split('://', 1)[1]
        elif self.database_url.startswith('mysql://'):
            self.database_url = self.database_url.replace('mysql://', 'mysql+pymysql://', 1)

    @property
    def storage_root(self):
        return self.media_root / 'attachments'

    @property
    def backup_root(self):
        return runtime_path(os.getenv('BACKUP_ROOT') or self.data_dir / 'backups')
