"""iPhone reminder subscriptions and daily schedules."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.mysql import DATETIME

revision = '0006_record_reminders'
down_revision = '0005_welcome_settings'
branch_labels = depends_on = None


def upgrade():
    col = sa.Column
    stamp = sa.DateTime(timezone=True).with_variant(DATETIME(fsp=6), 'mysql')

    def owner(primary=False):
        return col('user_id', sa.BigInteger().with_variant(sa.Integer(), 'sqlite'),
                   sa.ForeignKey('cb_users.id', ondelete='CASCADE'), nullable=False, primary_key=primary)

    op.create_table('cb_reminder_settings', owner(True), col('enabled', sa.Boolean, nullable=False),
                    col('timezone', sa.String(80), nullable=False),
                    *(col(key, sa.Integer, nullable=False) for key in
                      ('start', 'end', 'minimum', 'maximum', 'revision')),
                    col('receiver', sa.String(80)), col('changed', stamp, nullable=False))
    op.create_table('cb_reminder_devices', col('id', sa.String(80), primary_key=True), owner(),
                    col('token', sa.String(255), unique=True, nullable=False),
                    col('binding', sa.String(32), nullable=False), col('revoke_hash', sa.String(64), nullable=False))
    op.create_table('cb_reminder_days', owner(True), col('local_date', sa.Date, primary_key=True),
                    col('completed', sa.Boolean, nullable=False), col('revision', sa.Integer, nullable=False))
    op.create_table('cb_reminder_points', col('id', sa.String(32), primary_key=True), owner(),
                    col('local_date', sa.Date, nullable=False), col('revision', sa.Integer, nullable=False),
                    col('slot', sa.String(64), nullable=False), col('scheduled', stamp, nullable=False),
                    col('expires', stamp, nullable=False), col('status', sa.String(24), nullable=False),
                    col('ticket', sa.String(128)), col('binding', sa.String(32)),
                    col('claimed_at', stamp), col('retry_at', stamp), col('snooze_result', sa.String(80)),
                    sa.UniqueConstraint('user_id', 'local_date', 'revision', 'slot'))
    for table in ('cb_reminder_devices', 'cb_reminder_points'):
        op.create_index('ix_' + table + '_user_id', table, ['user_id'])
    op.create_index('ix_reminder_due', 'cb_reminder_points', ['status', 'scheduled'])


def downgrade():
    raise RuntimeError('请从备份恢复提醒配置')
