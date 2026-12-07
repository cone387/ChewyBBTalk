from datetime import UTC, datetime

from sqlalchemy import select

BASE = '/api/v1/bbtalk/reminders'
DEVICE = 'test-installation-12345'
TOKEN = 'ExpoPushToken[test1234567890]'


def enable(client, **overrides):
    assert client.put(f'{BASE}/devices/{DEVICE}', json={'token': TOKEN, 'revoke_key': 'a' * 40}).status_code == 200
    settings = dict(enabled=True, timezone='UTC', start=540, end=1260, minimum=2, maximum=4,
                    revision=0, receiver=DEVICE)
    return client.put(BASE + '/settings', json=settings | overrides)


def test_settings_and_completion(client, app):
    assert client.get(BASE + '/settings').json()['enabled'] is False
    response = enable(client)
    assert response.status_code == 200, response.text
    assert response.json()['revision'] == 1
    assert enable(client).status_code == 409
    assert enable(client, maximum=9).status_code == 422
    response = client.post('/api/v1/bbtalk', json={'content': 'day one'})
    assert response.is_success, response.text
    from models.reminders import ReminderDay
    with app.state.sessions() as db:
        day = db.scalar(select(ReminderDay))
        assert day.local_date == datetime.now(UTC).date()
        assert day.completed
