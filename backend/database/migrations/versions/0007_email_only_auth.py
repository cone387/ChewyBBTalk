"""Email-only authentication schema, unique emails, and DB-backed verification codes."""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME

revision = '0007_email_only_auth'
down_revision = '0006_record_reminders'
branch_labels = depends_on = None


def _preflight_and_normalize_users(connection):
    users = sa.table(
        'cb_users',
        sa.column('id', sa.BigInteger),
        sa.column('username', sa.String),
        sa.column('email', sa.String),
    )
    rows = connection.execute(
        sa.select(users.c.id, users.c.username, users.c.email).order_by(users.c.id)
    ).all()

    normalized_by_id = {}
    seen_emails = {}
    empty_users = []
    duplicate_users = {}
    for user_id, username, raw_email in rows:
        normalized = (raw_email or '').strip().lower()
        if not normalized:
            empty_users.append(f'{user_id}({username})')
            continue
        if normalized in seen_emails:
            duplicate_users.setdefault(normalized, [seen_emails[normalized]]).append(
                f'{user_id}({username})'
            )
        else:
            seen_emails[normalized] = f'{user_id}({username})'
        normalized_by_id[user_id] = (raw_email, normalized)

    errors = []
    if empty_users:
        errors.append(f'存在空邮箱用户: {", ".join(empty_users)}')
    if duplicate_users:
        details = '; '.join(
            f'{email}: {", ".join(owners)}' for email, owners in duplicate_users.items()
        )
        errors.append(f'存在重复邮箱用户: {details}')
    if errors:
        raise RuntimeError(
            '0007_email_only_auth 迁移前置检查失败，请先清理或补全用户邮箱后再迁移：'
            + '；'.join(errors)
        )

    identities = sa.table(
        'cb_identities',
        sa.column('id', sa.BigInteger),
        sa.column('user_id', sa.BigInteger),
        sa.column('identity_type', sa.String),
        sa.column('identifier', sa.String),
    )
    identity_rows = connection.execute(
        sa.select(
            identities.c.id,
            identities.c.user_id,
            identities.c.identifier,
        ).where(identities.c.identity_type == 'password')
    ).all()

    seen_password_users = set()
    existing_identifiers = set()
    identity_updates = []
    for identity_id, user_id, current_identifier in identity_rows:
        existing_identifiers.add(current_identifier)
        if user_id not in normalized_by_id:
            continue
        if user_id in seen_password_users:
            raise RuntimeError(
                f'0007_email_only_auth 迁移前置检查失败：用户 {user_id} 存在多个 password 身份记录'
            )
        seen_password_users.add(user_id)
        target_identifier = normalized_by_id[user_id][1]
        if current_identifier != target_identifier:
            identity_updates.append((identity_id, target_identifier))

    for user_id, (raw_email, normalized) in normalized_by_id.items():
        if raw_email != normalized:
            connection.execute(
                users.update().where(users.c.id == user_id).values(email=normalized)
            )

    if identity_updates:
        # Two-step identifier update prevents transient unique constraint collisions.
        staged = []
        for identity_id, target_identifier in identity_updates:
            temp_identifier = f'__m0007_{identity_id}'
            while temp_identifier in existing_identifiers:
                temp_identifier += '_'
            existing_identifiers.add(temp_identifier)
            staged.append((identity_id, temp_identifier, target_identifier))
        for identity_id, temp_identifier, _ in staged:
            connection.execute(
                identities.update()
                .where(identities.c.id == identity_id)
                .values(identifier=temp_identifier)
            )
        for identity_id, _, target_identifier in staged:
            connection.execute(
                identities.update()
                .where(identities.c.id == identity_id)
                .values(identifier=target_identifier)
            )


def upgrade():
    connection = op.get_bind()
    _preflight_and_normalize_users(connection)

    # On SQLite, batch_alter_table drops and recreates cb_users; with PRAGMA foreign_keys=ON
    # enabled inside a transaction, DROP TABLE cb_users cascade-deletes child rows.
    # Creating a unique index avoids rewriting cb_users while enforcing email uniqueness.
    if connection.dialect.name == 'sqlite':
        op.create_index('uq_cb_users_email', 'cb_users', ['email'], unique=True)
    else:
        op.create_unique_constraint('uq_cb_users_email', 'cb_users', ['email'])

    id_type = sa.BigInteger().with_variant(sa.Integer(), 'sqlite')
    stamp = sa.DateTime(timezone=True).with_variant(DATETIME(fsp=6), 'mysql')
    op.create_table(
        'cb_email_codes',
        sa.Column('id', id_type, primary_key=True),
        sa.Column('email', sa.String(254), nullable=False),
        sa.Column('purpose', sa.String(32), nullable=False),
        sa.Column(
            'user_id',
            id_type,
            sa.ForeignKey('cb_users.id', ondelete='CASCADE'),
            nullable=True,
        ),
        sa.Column('code_hash', sa.String(64), nullable=False),
        sa.Column('attempts', sa.Integer(), nullable=False),
        sa.Column('max_attempts', sa.Integer(), nullable=False),
        sa.Column('created_at', stamp, nullable=False),
        sa.Column('expires_at', stamp, nullable=False),
        sa.Column('consumed_at', stamp, nullable=True),
        mysql_charset='utf8mb4',
        mysql_collate='utf8mb4_bin',
    )
    op.create_index('ix_cb_email_codes_user_id', 'cb_email_codes', ['user_id'])
    op.create_index(
        'ix_cb_email_codes_lookup', 'cb_email_codes', ['email', 'purpose', 'created_at']
    )
    op.create_index('ix_cb_email_codes_expires', 'cb_email_codes', ['expires_at'])

    if sa.inspect(connection).has_table('cb_password_recovery'):
        op.drop_table('cb_password_recovery')


def downgrade():
    raise RuntimeError('请从备份恢复认证数据')
