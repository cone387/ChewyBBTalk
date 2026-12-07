from datetime import timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import select, update

from models import BBTalk, User
from models.reminders import ReminderDay, ReminderPoint, ReminderSettings
from services.reminder_schedule import boundary


def lock_owner(db, user_id):
    db.execute(
        # A non-key update can coexist with foreign-key checks for concurrent record inserts.
        update(User).where(User.id == user_id).values(update_time=User.update_time)
    )


def get_day(db, pref, stamp):
    zone = ZoneInfo(pref.timezone)
    day = stamp.astimezone(zone).date()
    row = db.get(ReminderDay, (pref.user_id, day))
    if row is None:
        row = ReminderDay(user_id=pref.user_id, local_date=day, completed=False, revision=-1)
        db.add(row)
    if not row.completed:
        row.completed = (
            db.scalar(
                select(BBTalk.id)
                .where(
                    BBTalk.user_id == pref.user_id,
                    BBTalk.create_time >= boundary(day, zone, 0),
                    BBTalk.create_time < boundary(day + timedelta(days=1), zone, 0),
                )
                .limit(1)
            )
            is not None
        )
    return row


def cancel_pending(db, user_id, day=None):
    query = update(ReminderPoint).where(
        ReminderPoint.user_id == user_id, ReminderPoint.status == 'pending'
    )
    if day is not None:
        query = query.where(ReminderPoint.local_date == day)
    db.execute(query.values(status='cancelled'))


def mark_recorded(db, user_id, created_at):
    pref = db.get(ReminderSettings, user_id)
    if pref:
        lock_owner(db, user_id)
        db.refresh(pref)
        day = get_day(db, pref, created_at)
        day.completed = True
        cancel_pending(db, user_id, day.local_date)
