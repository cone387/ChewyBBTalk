from datetime import UTC, datetime

from sqlalchemy import select

from models.reminders import ReminderPoint, ReminderSettings
from services.reminder_due import prepare_due, snooze


def test_followups_and_snooze(app):
    def at(hour, minute):
        return datetime(2026, 12, 7, hour, minute, tzinfo=UTC)

    with app.state.sessions() as db:
        pref = ReminderSettings(
            user_id=app.state.owner_id,
            enabled=True,
            timezone='UTC',
            changed=at(8, 0),
            revision=1,
            receiver='phone',
        )
        db.add(pref)
        db.flush()
        prepare_due(db, pref, at(8, 0))

        def pending():
            return list(
                db.scalars(
                    select(ReminderPoint.scheduled)
                    .where(ReminderPoint.status == 'pending', ReminderPoint.scheduled >= at(21, 0))
                    .order_by(ReminderPoint.scheduled)
                )
            )

        assert pending()[:3] == [at(21, 10), at(21, 20), at(21, 30)]
        point = db.scalar(select(ReminderPoint).where(ReminderPoint.scheduled == at(21, 10)))
        point.status = 'accepted'
        result = snooze(db, pref, point, at(21, 11))
        assert snooze(db, pref, point, at(21, 12)) == result
        assert pending()[:3] == [at(21, 41), at(21, 51), at(22, 1)]
        late_point = db.scalar(select(ReminderPoint).where(ReminderPoint.scheduled == at(23, 31)))
        late_point.status = 'accepted'
        assert snooze(db, pref, late_point, at(23, 32)) == 'until-midnight'
        assert all(stamp < at(23, 32) for stamp in pending())


def test_snooze_within_last_minute_before_midnight_stops_for_the_day(app):
    from datetime import timedelta

    def at(hour, minute, second=0):
        return datetime(2026, 12, 7, hour, minute, second, tzinfo=UTC)

    with app.state.sessions() as db:
        pref = ReminderSettings(
            user_id=app.state.owner_id,
            enabled=True,
            timezone='UTC',
            changed=at(8, 0),
            revision=1,
            receiver='phone',
        )
        db.add(pref)
        db.flush()
        prepare_due(db, pref, at(8, 0))
        point = db.scalar(select(ReminderPoint).where(ReminderPoint.scheduled == at(23, 20)))
        point.status = 'accepted'
        assert snooze(db, pref, point, at(23, 29, 45)) == 'until-midnight'
        assert (
            db.scalar(
                select(ReminderPoint.id).where(
                    ReminderPoint.status == 'pending',
                    ReminderPoint.scheduled >= at(23, 20) + timedelta(minutes=1),
                )
            )
            is None
        )
