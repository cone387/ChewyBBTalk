from datetime import UTC, datetime, timedelta

from models.reminders import ReminderSettings, ReminderDevice
from services.reminder_delivery import run_once


def test_replan_preserves_last_regular_dispatch_interval(app):
    from services.reminder_delivery import claim
    from models.reminders import ReminderPoint, ReminderDay

    clock = datetime(2026, 12, 7, 9, 30, tzinfo=UTC)
    owner = app.state.owner_id
    with app.state.sessions.begin() as db:
        db.add(
            ReminderSettings(
                user_id=owner,
                enabled=True,
                receiver='phone',
                timezone='UTC',
                changed=clock,
                revision=2,
            )
        )
        db.add(ReminderDay(user_id=owner, local_date=clock.date(), completed=False, revision=2))
        db.add(ReminderDevice(id='phone', user_id=owner, token='test', revoke_hash='test'))
        for revision, status, offset in [(1, 'accepted', -6), (2, 'pending', 0)]:
            db.add(
                ReminderPoint(
                    user_id=owner,
                    local_date=clock.date(),
                    revision=revision,
                    slot='regular-1',
                    status=status,
                    scheduled=clock + timedelta(minutes=offset),
                    claimed_at=clock + timedelta(minutes=offset) if status == 'accepted' else None,
                    expires=clock + timedelta(minutes=5),
                )
            )
    assert claim(app.state.sessions, owner, clock) is None


def test_concurrent_workers_and_stale_receipt(app):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from models.reminders import ReminderPoint
    from services.reminder_delivery import save_result
    from sqlalchemy import select

    clock = datetime(2026, 12, 7, 21, 10, tzinfo=UTC)
    owner = app.state.owner_id
    with app.state.sessions.begin() as db:
        db.add(
            ReminderSettings(
                user_id=owner,
                enabled=True,
                receiver='phone',
                timezone='UTC',
                changed=clock - timedelta(days=1),
                revision=1,
            )
        )
        db.add(ReminderDevice(id='phone', user_id=owner, token='test', revoke_hash='test'))
    client = Push()
    gate = Barrier(2)

    def tick(_):
        gate.wait()
        run_once(app.state.sessions, clock, client)

    with ThreadPoolExecutor(max_workers=2) as workers:
        list(workers.map(tick, range(2)))
    assert len(client.messages) == 1
    with app.state.sessions.begin() as db:
        point_id = db.scalar(select(ReminderPoint.id).where(ReminderPoint.status == 'accepted'))
        db.get(ReminderDevice, 'phone').binding = 'rotated'
    save_result(
        app.state.sessions,
        owner,
        point_id,
        {'details': {'error': 'DeviceNotRegistered'}},
        clock,
        receipt=True,
    )
    with app.state.sessions() as db:
        assert db.get(ReminderDevice, 'phone').binding == 'rotated'


def test_ambiguous_network_send_is_never_retried(app):
    clock = datetime(2026, 12, 7, 21, 10, tzinfo=UTC)
    with app.state.sessions.begin() as db:
        db.add(
            ReminderSettings(
                user_id=app.state.owner_id,
                enabled=True,
                receiver='phone',
                timezone='UTC',
                changed=clock - timedelta(days=1),
                revision=1,
            )
        )
        db.add(
            ReminderDevice(id='phone', user_id=app.state.owner_id, token='test', revoke_hash='test')
        )

    class Interrupted(Push):
        def send(self, message):
            self.messages.append(message)
            raise TimeoutError

    client = Interrupted()
    run_once(app.state.sessions, clock, client)
    run_once(app.state.sessions, clock + timedelta(minutes=1), client)
    assert len(client.messages) == 1


class Push:
    def __init__(self):
        self.messages = []

    def send(self, message):
        self.messages.append(message)
        return {'status': 'ok', 'id': 'ticket'}

    def receipt(self, ticket):
        return {'status': 'ok'}


def test_sends_once_and_stops_after_completion(app):
    clock = datetime(2026, 12, 7, 21, 10, tzinfo=UTC)
    with app.state.sessions.begin() as db:
        db.add(
            ReminderSettings(
                user_id=app.state.owner_id,
                enabled=True,
                receiver='phone',
                timezone='UTC',
                changed=clock - timedelta(days=1),
                revision=1,
            )
        )
        db.add(
            ReminderDevice(id='phone', user_id=app.state.owner_id, token='test', revoke_hash='test')
        )
    client = Push()
    run_once(app.state.sessions, clock, client)
    run_once(app.state.sessions, clock, client)
    assert len(client.messages) == 1
    assert client.messages[0]['title'] == '要 BB 什么吗？'
    assert client.messages[0]['priority'] == 'default'
    assert client.messages[0]['sound'] == 'default'
    from models.reminders import ReminderDay

    with app.state.sessions.begin() as db:
        db.get(ReminderDay, (app.state.owner_id, clock.date())).completed = True
    run_once(app.state.sessions, clock + timedelta(minutes=10), client)
    assert len(client.messages) == 1
