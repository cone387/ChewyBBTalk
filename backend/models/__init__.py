"""Native SQLAlchemy schema; historical identifiers survive versioned adoption."""

import base64
import colorsys
import random
from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    column,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.mysql import DATETIME, DOUBLE, LONGTEXT
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship
from sqlalchemy.types import TypeDecorator


def now():
    return datetime.now(timezone.utc)


def uid():
    return base64.urlsafe_b64encode(uuid4().bytes).decode()[:22]


def tag_color():
    rgb = colorsys.hls_to_rgb(random.random(), random.uniform(0.45, 0.7), random.uniform(0.6, 0.9))
    return '#{:02x}{:02x}{:02x}'.format(*(int(value * 255) for value in rgb))


class UTCDateTime(TypeDecorator):
    impl = DateTime
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == 'mysql':
            return dialect.type_descriptor(DATETIME(fsp=6))
        return dialect.type_descriptor(DateTime(timezone=dialect.name == 'postgresql'))

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        value = (
            value.replace(tzinfo=timezone.utc)
            if value.tzinfo is None
            else value.astimezone(timezone.utc)
        )
        return value if dialect.name == 'postgresql' else value.replace(tzinfo=None)

    def process_result_value(self, value, dialect):
        return (
            value.replace(tzinfo=timezone.utc)
            if value is not None and value.tzinfo is None
            else value
        )


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            'ix': 'ix_%(table_name)s_%(column_0_name)s',
            'uq': 'uq_%(table_name)s_%(column_0_name)s',
            'ck': 'ck_%(table_name)s_%(constraint_name)s',
            'fk': 'fk_%(table_name)s_%(column_0_name)s',
            'pk': 'pk_%(table_name)s',
        }
    )


ID = BigInteger().with_variant(Integer, 'sqlite')


class User(Base):
    __tablename__ = 'cb_users'
    __table_args__ = (CheckConstraint('credential_version >= 0', name='credential_version'),)
    id: Mapped[int] = mapped_column(ID, primary_key=True)
    username: Mapped[str] = mapped_column(String(150), unique=True)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    display_name: Mapped[str] = mapped_column(String(150), default='')
    avatar: Mapped[str] = mapped_column(String(200), default='')
    bio: Mapped[str] = mapped_column(Text().with_variant(LONGTEXT(), 'mysql'), default='')
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_staff: Mapped[bool] = mapped_column(Boolean, default=False)
    is_superuser: Mapped[bool] = mapped_column(Boolean, default=False)
    credential_version: Mapped[int] = mapped_column(Integer, default=0)
    create_time: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    update_time: Mapped[datetime] = mapped_column(UTCDateTime, default=now, onupdate=now)
    last_login: Mapped[datetime | None] = mapped_column(UTCDateTime)

    def __str__(self):
        return self.username


class WelcomeSettings(Base):
    __tablename__ = 'cb_welcome_settings'
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    quotes: Mapped[list] = mapped_column(JSON().with_variant(JSONB(), 'postgresql'), default=list)
    revision: Mapped[int] = mapped_column(Integer, default=0)
    remaining: Mapped[list] = mapped_column(JSON().with_variant(JSONB(), 'postgresql'), default=list)
    last_id: Mapped[str] = mapped_column(String(64), default='')


class Identity(Base):
    __tablename__ = 'cb_identities'
    __table_args__ = (UniqueConstraint('identity_type', 'identifier'),)
    id: Mapped[int] = mapped_column(ID, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'), index=True)
    identity_type: Mapped[str] = mapped_column(String(32), default='password')
    identifier: Mapped[str] = mapped_column(String(255))
    credential: Mapped[str] = mapped_column(Text().with_variant(LONGTEXT(), 'mysql'), default='')
    provider: Mapped[str] = mapped_column(String(32), default='')
    provider_user_id: Mapped[str] = mapped_column(String(255), default='')
    is_verified: Mapped[bool] = mapped_column(Boolean, default=True)
    is_primary: Mapped[bool] = mapped_column(Boolean, default=True)
    create_time: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    update_time: Mapped[datetime] = mapped_column(UTCDateTime, default=now, onupdate=now)
    last_used: Mapped[datetime | None] = mapped_column(UTCDateTime)


class Owned:
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'), index=True)
    create_time: Mapped[datetime] = mapped_column(UTCDateTime, default=now, index=True)
    update_time: Mapped[datetime] = mapped_column(
        UTCDateTime, default=now, onupdate=now, index=True
    )


class Tag(Owned, Base):
    __tablename__ = 'cb_tags'
    __table_args__ = (
        UniqueConstraint('name', 'user_id'),
        CheckConstraint(func.char_length(column('uid')).between(1, 64), name='uid_length'),
        Index('ix_cb_tags_user_sort', 'user_id', 'sort_order', 'id'),
    )
    uid: Mapped[str] = mapped_column(String(64), unique=True, default=uid)
    name: Mapped[str] = mapped_column(String(50))
    color: Mapped[str] = mapped_column(String(7), default=tag_color)
    sort_order: Mapped[float] = mapped_column(
        Float().with_variant(DOUBLE(asdecimal=False), 'mysql'), default=0
    )


class RecordTag(Base):
    __tablename__ = 'cb_bbtalk_tag_relations'
    __table_args__ = (UniqueConstraint('bbtalk_id', 'tag_id'),)
    id: Mapped[int] = mapped_column(ID, primary_key=True)
    bbtalk_id: Mapped[int] = mapped_column(
        ForeignKey('cb_bbtalks.id', ondelete='CASCADE'), index=True
    )
    tag_id: Mapped[int] = mapped_column(ForeignKey('cb_tags.id', ondelete='CASCADE'), index=True)


class BBTalk(Owned, Base):
    __tablename__ = 'cb_bbtalks'
    __table_args__ = (
        Index('ix_cb_bbtalks_user_update', 'user_id', 'update_time'),
        Index('ix_cb_bbtalks_user_create', 'user_id', 'create_time'),
        CheckConstraint(func.char_length(column('uid')).between(1, 64), name='uid_length'),
        CheckConstraint(
            'json_valid(attachments)', name='attachments_json', info={'dialects': ('sqlite',)}
        ).ddl_if(dialect='sqlite'),
        CheckConstraint(
            'json_valid(context)', name='context_json', info={'dialects': ('sqlite',)}
        ).ddl_if(dialect='sqlite'),
    )
    uid: Mapped[str] = mapped_column(String(64), unique=True, default=uid)
    content: Mapped[str] = mapped_column(Text().with_variant(LONGTEXT(), 'mysql'))
    visibility: Mapped[str] = mapped_column(String(16), default='private')
    attachments: Mapped[list] = mapped_column(
        JSON().with_variant(JSONB(), 'postgresql'), default=list
    )
    context: Mapped[dict] = mapped_column(JSON().with_variant(JSONB(), 'postgresql'), default=dict)
    is_pinned: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    tags: Mapped[list[Tag]] = relationship(secondary='cb_bbtalk_tag_relations', lazy='selectin')


class Comment(Owned, Base):
    __tablename__ = 'cb_comments'
    __table_args__ = (
        CheckConstraint(func.char_length(column('uid')).between(1, 64), name='uid_length'),
        Index('ix_cb_comments_record_time', 'bbtalk_id', 'create_time', 'id'),
    )
    uid: Mapped[str] = mapped_column(String(64), unique=True, default=uid)
    bbtalk_id: Mapped[int] = mapped_column(
        ForeignKey('cb_bbtalks.id', ondelete='CASCADE'), index=True
    )
    content: Mapped[str] = mapped_column(Text().with_variant(LONGTEXT(), 'mysql'))


class StorageConfig(Owned, Base):
    __tablename__ = 'cb_user_storage_settings'
    __table_args__ = (
        UniqueConstraint('user_id', 'name'),
        Index('ix_cb_user_storage_settings_user_active', 'user_id', 'is_active'),
    )
    name: Mapped[str] = mapped_column(String(100), default='默认配置')
    storage_type: Mapped[str] = mapped_column(String(16), default='s3')
    s3_access_key_id: Mapped[str] = mapped_column(String(255), default='')
    s3_secret_access_key: Mapped[str] = mapped_column(String(255), default='')
    s3_bucket_name: Mapped[str] = mapped_column(String(255), default='')
    s3_region_name: Mapped[str] = mapped_column(String(64), default='us-east-1')
    s3_endpoint_url: Mapped[str] = mapped_column(String(500), default='')
    s3_custom_domain: Mapped[str] = mapped_column(String(255), default='')
    is_active: Mapped[bool] = mapped_column(Boolean, default=False)

    @property
    def is_s3_configured(self):
        return bool(
            self.storage_type == 's3'
            and self.s3_access_key_id
            and self.s3_secret_access_key
            and self.s3_bucket_name
        )


class Attachment(Base):
    __tablename__ = 'cb_attachments'
    __table_args__ = (Index('ix_cb_attachments_owner_created', 'owner_id', 'created_at'),)
    id: Mapped[str] = mapped_column(
        Uuid(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    original_name: Mapped[str] = mapped_column(String(255))
    storage_path: Mapped[str] = mapped_column(String(500))
    mime_type: Mapped[str] = mapped_column(String(100))
    size: Mapped[int] = mapped_column(BigInteger)
    owner_id: Mapped[str] = mapped_column(String(100), index=True)
    is_public: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    storage_config_id: Mapped[str | None] = mapped_column(String(100), index=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now, index=True)


class SubmissionReceipt(Base):
    __tablename__ = 'cb_submission_receipts'
    __table_args__ = (UniqueConstraint('user_id', 'key'),)
    id: Mapped[int] = mapped_column(ID, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'))
    key: Mapped[str] = mapped_column(String(128))
    payload_hash: Mapped[str] = mapped_column(String(64))
    record_id: Mapped[int | None] = mapped_column(
        ForeignKey('cb_bbtalks.id', ondelete='SET NULL'), index=True
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class DesktopAuthorization(Base):
    __tablename__ = 'cb_desktop_authorizations'
    code_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'), index=True)
    challenge: Mapped[str] = mapped_column(String(43))
    redirect_uri: Mapped[str] = mapped_column(String(200))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
    consumed: Mapped[bool] = mapped_column(Boolean, default=False)


class PasswordRecovery(Base):
    __tablename__ = 'cb_password_recovery'
    __table_args__ = (CheckConstraint('credential_version >= 0', name='credential_version'),)
    id: Mapped[int] = mapped_column(ID, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'), unique=True)
    code_hash: Mapped[str] = mapped_column(String(64))
    email: Mapped[str] = mapped_column(String(254))
    credential_version: Mapped[int] = mapped_column(Integer)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class EmailCode(Base):
    __tablename__ = 'cb_email_codes'
    __table_args__ = (
        Index('ix_cb_email_codes_lookup', 'email', 'purpose', 'created_at'),
        Index('ix_cb_email_codes_expires', 'expires_at'),
    )
    id: Mapped[int] = mapped_column(ID, primary_key=True)
    email: Mapped[str] = mapped_column(String(254))
    purpose: Mapped[str] = mapped_column(String(32))
    user_id: Mapped[int | None] = mapped_column(
        ID, ForeignKey('cb_users.id', ondelete='CASCADE'), nullable=True, index=True
    )
    code_hash: Mapped[str] = mapped_column(String(64))
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, default=5)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    consumed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class RefreshToken(Base):
    __tablename__ = 'cb_refresh_tokens'
    id: Mapped[int] = mapped_column(ID, primary_key=True)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey('cb_users.id', ondelete='SET NULL'), index=True
    )
    jti: Mapped[str] = mapped_column(String(255), unique=True)
    token: Mapped[str] = mapped_column(Text().with_variant(LONGTEXT(), 'mysql'))
    created_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=now)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class RevokedToken(Base):
    __tablename__ = 'cb_revoked_tokens'
    id: Mapped[int] = mapped_column(ID, primary_key=True)
    token_id: Mapped[int] = mapped_column(
        ForeignKey('cb_refresh_tokens.id', ondelete='CASCADE'), unique=True
    )
    revoked_at: Mapped[datetime] = mapped_column(UTCDateTime, default=now)


class SessionToken(Base):
    __tablename__ = 'cb_sessions'
    __table_args__ = (CheckConstraint('credential_version >= 0', name='credential_version'),)
    key_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'), index=True)
    credential_version: Mapped[int] = mapped_column(Integer)
    csrf: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class MigrationArchive(Base):
    __tablename__ = 'cb_migration_archive'
    source: Mapped[str] = mapped_column(String(64), primary_key=True)
    sequence: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    payload: Mapped[str] = mapped_column(Text().with_variant(LONGTEXT(), 'mysql'))


import models.reminders as _reminders  # noqa: E402, F401

# Preserve every Unicode value even when an older MySQL database defaults to latin1.
for _table in Base.metadata.tables.values():
    _table.dialect_options['mysql']['charset'] = 'utf8mb4'
    _table.dialect_options['mysql']['collate'] = 'utf8mb4_bin'
