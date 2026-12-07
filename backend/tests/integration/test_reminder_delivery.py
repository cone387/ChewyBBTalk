from datetime import UTC, datetime, timedelta

from models.reminders import ReminderSettings, ReminderDevice
from services.reminder_delivery import run_once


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
        db.add(ReminderSettings(user_id=app.state.owner_id, enabled=True, receiver='phone',
                                timezone='UTC', changed=clock-timedelta(days=1), revision=1))
        db.add(ReminderDevice(id='phone', user_id=app.state.owner_id, token='test', revoke_hash='test'))
    client = Push()
    run_once(app.state.sessions, clock, client)
    run_once(app.state.sessions, clock, client)
    assert len(client.messages) == 1
    assert client.messages[0]['title'] == '要 BB 什么吗？'
    from models.reminders import ReminderDay
    with app.state.sessions.begin() as db:
        db.get(ReminderDay, (app.state.owner_id, clock.date())).completed = True
    run_once(app.state.sessions, clock+timedelta(minutes=10), client)
    assert len(client.messages) == 1
