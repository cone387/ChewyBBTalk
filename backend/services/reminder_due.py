from datetime import timedelta
from random import SystemRandom
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, update

from models.reminders import ReminderPoint
from services.reminder_schedule import MINUTE, boundary, followup_times, regular_times
from services.reminder_state import get_day


def add_point(db, pref, day, slot, when, cutoff, status='pending'):
    db.add(
        ReminderPoint(
            user_id=pref.user_id,
            local_date=day,
            revision=pref.revision,
            slot=slot,
            scheduled=when,
            expires=min(when + 5 * MINUTE, cutoff),
            status=status,
        )
    )


def prepare_due(db, pref, stamp):
    day = get_day(db, pref, stamp)
    if day.completed or day.revision == pref.revision:
        return day
    zone = ZoneInfo(pref.timezone)
    start = boundary(day.local_date, zone, pref.start)
    end = boundary(day.local_date, zone, pref.end, end=True)
    midnight = boundary(day.local_date + timedelta(days=1), zone, 0)
    times = regular_times(start, end, pref.minimum, pref.maximum, SystemRandom())
    consumed = db.scalar(
        select(func.count())
        .select_from(ReminderPoint)
        .where(
            ReminderPoint.user_id == pref.user_id,
            ReminderPoint.local_date == day.local_date,
            ReminderPoint.slot.startswith('regular-'),
            ReminderPoint.status != 'cancelled',
        )
    )
    remaining = max(0, len(times) - consumed)
    for index, when in enumerate(times):
        if day.revision >= 0 and when < stamp:
            continue
        if not remaining:
            break
        status = 'expired' if when < pref.changed or when + 5 * MINUTE <= stamp else 'pending'
        add_point(db, pref, day.local_date, f'regular-{index}', when, end, status)
        remaining -= 1
    for index, when in enumerate(followup_times(end, midnight)):
        if when >= pref.changed and when + 5 * MINUTE > stamp:
            add_point(db, pref, day.local_date, f'follow-{index}', when, midnight)
    day.revision = pref.revision
    return day


def snooze(db, pref, point, stamp):
    if point.snooze_result:
        return point.snooze_result
    when = stamp + 30 * MINUTE
    zone = ZoneInfo(pref.timezone)
    day = get_day(db, pref, stamp)
    midnight = boundary(day.local_date + timedelta(days=1), zone, 0)
    pending = (
        ReminderPoint.user_id == pref.user_id,
        ReminderPoint.local_date == day.local_date,
        ReminderPoint.revision == pref.revision,
        ReminderPoint.status == 'pending',
    )
    if (
        day.completed
        or point.local_date != day.local_date
        or point.revision != pref.revision
        or not pref.enabled
        or point.slot.startswith('delay-')
    ):
        result = 'expired'
    elif when + MINUTE > midnight:
        db.execute(update(ReminderPoint).where(*pending).values(status='cancelled'))
        result = 'until-midnight'
    else:
        end = boundary(day.local_date, zone, pref.end, end=True)
        competing = db.scalar(
            select(ReminderPoint.id)
            .where(
                *pending,
                ReminderPoint.slot.startswith('regular-'),
                ReminderPoint.scheduled >= stamp,
                ReminderPoint.scheduled < when + 30 * MINUTE,
            )
            .limit(1)
        )
        if competing and stamp < end:
            result = 'merged'
        else:
            db.execute(
                update(ReminderPoint)
                .where(*pending, ReminderPoint.scheduled >= stamp, ReminderPoint.scheduled <= when)
                .values(status='cancelled')
            )
            add_point(db, pref, day.local_date, 'delay-' + point.id, when, midnight)
            if when >= end:
                db.execute(
                    update(ReminderPoint)
                    .where(*pending, ReminderPoint.slot.startswith('follow-'))
                    .values(status='cancelled')
                )
                for i, later in enumerate(followup_times(when, midnight)):
                    add_point(db, pref, day.local_date, f'follow-{point.id}-{i}', later, midnight)
            result = when.isoformat()
    point.snooze_result = result
    return result
