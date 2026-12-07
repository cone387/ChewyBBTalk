from datetime import date, datetime

from sqlalchemy import ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from models import Base, UTCDateTime, uid


class ReminderSettings(Base):
    __tablename__ = 'cb_reminder_settings'
    user_id: Mapped[int] = mapped_column(
        ForeignKey('cb_users.id', ondelete='CASCADE'), primary_key=True
    )
    enabled: Mapped[bool] = mapped_column(default=False)
    timezone: Mapped[str] = mapped_column(String(80), default='UTC')
    start: Mapped[int] = mapped_column(default=540)
    end: Mapped[int] = mapped_column(default=1260)
    minimum: Mapped[int] = mapped_column(default=2)
    maximum: Mapped[int] = mapped_column(default=4)
    revision: Mapped[int] = mapped_column(default=0)
    receiver: Mapped[str | None] = mapped_column(String(80))
    changed: Mapped[datetime] = mapped_column(UTCDateTime)


class ReminderDevice(Base):
    __tablename__ = 'cb_reminder_devices'
    id: Mapped[str] = mapped_column(String(80), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'), index=True)
    token: Mapped[str] = mapped_column(String(255), unique=True)
    binding: Mapped[str] = mapped_column(String(32), default=uid)
    revoke_hash: Mapped[str] = mapped_column(String(64))


class ReminderDay(Base):
    __tablename__ = 'cb_reminder_days'
    user_id: Mapped[int] = mapped_column(
        ForeignKey('cb_users.id', ondelete='CASCADE'), primary_key=True
    )
    local_date: Mapped[date] = mapped_column(primary_key=True)
    completed: Mapped[bool] = mapped_column(default=False)
    revision: Mapped[int] = mapped_column(default=-1)


class ReminderPoint(Base):
    __tablename__ = 'cb_reminder_points'
    __table_args__ = (
        UniqueConstraint('user_id', 'local_date', 'revision', 'slot'),
        Index('ix_reminder_due', 'status', 'scheduled'),
    )
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=uid)
    user_id: Mapped[int] = mapped_column(ForeignKey('cb_users.id', ondelete='CASCADE'), index=True)
    local_date: Mapped[date]
    revision: Mapped[int]
    slot: Mapped[str] = mapped_column(String(64))
    scheduled: Mapped[datetime] = mapped_column(UTCDateTime)
    expires: Mapped[datetime] = mapped_column(UTCDateTime)
    status: Mapped[str] = mapped_column(String(24), default='pending')
    ticket: Mapped[str | None] = mapped_column(String(128))
    binding: Mapped[str | None] = mapped_column(String(32))
    claimed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    retry_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    snooze_result: Mapped[str | None] = mapped_column(String(80))
