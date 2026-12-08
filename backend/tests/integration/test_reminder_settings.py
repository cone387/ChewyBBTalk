from datetime import UTC, datetime

from sqlalchemy import select

BASE = '/api/v1/bbtalk/reminders'
DEVICE = 'test-installation-12345'
TOKEN = 'ExpoPushToken[test1234567890]'


def enable(client, **overrides):
    assert (
        client.put(
            f'{BASE}/devices/{DEVICE}', json={'token': TOKEN, 'revoke_key': 'a' * 40}
        ).status_code
        == 200
    )
    settings = dict(
        enabled=True,
        timezone='UTC',
        start=540,
        end=1260,
        minimum=2,
        maximum=4,
        revision=0,
        receiver=DEVICE,
    )
    return client.put(BASE + '/settings', json=settings | overrides)


def test_first_record_before_enable_stays_complete_after_deletion(client, app):
    from models.reminders import ReminderDay

    response = client.post('/api/v1/bbtalk', json={'content': 'already recorded'})
    assert response.is_success
    assert enable(client).is_success
    assert client.delete('/api/v1/bbtalk/' + response.json()['uid']).is_success
    with app.state.sessions() as db:
        assert db.get(ReminderDay, (app.state.owner_id, datetime.now(UTC).date())).completed


def test_service_switch_is_visible_before_requesting_phone_permission(client, monkeypatch):
    monkeypatch.delenv('RECORD_REMINDERS_ENABLED', raising=False)
    assert client.get(BASE + '/settings').json()['delivery_enabled'] is False
    monkeypatch.setenv('RECORD_REMINDERS_ENABLED', 'true')
    assert client.get(BASE + '/settings').json()['delivery_enabled'] is True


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


def test_reinstall_same_token_replaces_stale_device_without_409(client, app):
    from models.reminders import ReminderDevice, ReminderSettings

    assert enable(client).is_success
    replacement = 'reinstalled-installation-67890'
    response = client.put(
        f'{BASE}/devices/{replacement}', json={'token': TOKEN, 'revoke_key': 'b' * 40}
    )
    assert response.status_code == 200, response.text
    with app.state.sessions() as db:
        assert db.get(ReminderDevice, DEVICE) is None
        assert db.get(ReminderDevice, replacement).token == TOKEN
        pref = db.get(ReminderSettings, app.state.owner_id)
        assert pref.enabled is False
        assert pref.receiver is None
