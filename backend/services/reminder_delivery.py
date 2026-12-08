"""Claim a reminder before external I/O; uncertain sends are never replayed."""

import json
import logging
import os
import time
from datetime import timedelta
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from sqlalchemy import delete, select, update

from core.config import boolean
from models import now
from models.reminders import ReminderDay, ReminderDevice, ReminderPoint, ReminderSettings
from services.reminder_due import prepare_due
from services.reminder_state import cancel_pending, lock_owner

log = logging.getLogger(__name__)


class ExpoPush:
    def post(self, path, body):
        headers = {'Content-Type': 'application/json', 'Accept': 'application/json'}
        if token := os.environ.get('EXPO_PUSH_ACCESS_TOKEN'):
            headers['Authorization'] = 'Bearer ' + token
        request = Request(
            'https://exp.host/--/api/v2/push/' + path,
            data=json.dumps(body).encode(),
            headers=headers,
        )
        with urlopen(request, timeout=8) as response:
            return json.load(response)['data']

    def send(self, message):
        return self.post('send', message)

    def receipt(self, ticket):
        return self.post('getReceipts', {'ids': [ticket]}).get(ticket)


def claim(sessions, owner, stamp):
    with sessions.begin() as db:
        lock_owner(db, owner)
        pref = db.get(ReminderSettings, owner)
        if not pref or not pref.enabled or not pref.receiver:
            return
        device = db.get(ReminderDevice, pref.receiver)
        if not device or device.user_id != owner:
            return
        day = prepare_due(db, pref, stamp)
        if day.completed:
            return
        point = db.scalar(
            select(ReminderPoint)
            .where(
                ReminderPoint.user_id == owner,
                ReminderPoint.status == 'pending',
                ReminderPoint.local_date == day.local_date,
                ReminderPoint.revision == pref.revision,
                ReminderPoint.scheduled <= stamp,
                ReminderPoint.expires > stamp,
                (ReminderPoint.retry_at.is_(None) | (ReminderPoint.retry_at <= stamp)),
            )
            .order_by(ReminderPoint.scheduled.desc())
            .limit(1)
        )
        if point:
            if point.slot.startswith('regular-') and db.scalar(
                select(ReminderPoint.id)
                .where(
                    ReminderPoint.user_id == owner,
                    ReminderPoint.slot.startswith('regular-'),
                    ReminderPoint.status.in_(('sending', 'accepted', 'confirmed', 'unknown')),
                    ReminderPoint.claimed_at > stamp - timedelta(minutes=30),
                )
                .limit(1)
            ):
                point.status = 'skipped'
                return
            point.claimed_at = stamp
            point.status = 'sending'
            point.binding = device.binding
            return point.id, {
                'to': device.token,
                'title': '要 BB 什么吗？',
                'body': '小事也行，记一句吧。',
                'sound': 'default',
                'ttl': int((point.expires - stamp).total_seconds()),
                'priority': 'default',
                'categoryId': 'record-reminder-open'
                if point.slot.startswith('delay-')
                else 'record-reminder',
                'data': {
                    'v': 1,
                    'kind': 'record-reminder',
                    'id': point.id,
                    'binding': device.binding,
                },
            }


def save_result(sessions, owner, point_id, result, stamp, *, receipt=False):
    with sessions.begin() as db:
        lock_owner(db, owner)
        point = db.get(ReminderPoint, point_id)
        if not point or point.status != ('accepted' if receipt else 'sending'):
            return
        if result.get('status') == 'ok':
            point.status = 'confirmed' if receipt else 'accepted'
            if not receipt:
                point.ticket = result['id']
            point.retry_at = stamp + timedelta(minutes=15)
            return
        reason = result.get('details', {}).get('error')
        if reason == 'MessageRateExceeded' and not receipt:
            log.warning('Reminder send rate-limited (%s)', point_id)
            point.status = 'pending'
            point.retry_at = stamp + timedelta(minutes=1)
            return
        point.status = 'unknown' if reason == 'unknown' else 'failed'
        log.warning(
            'Reminder %s %s (%s, reason=%s)',
            'receipt' if receipt else 'send',
            point.status,
            point_id,
            reason or 'unknown',
        )
        if reason == 'DeviceNotRegistered':
            pref = db.get(ReminderSettings, owner)
            device = (
                db.scalar(
                    select(ReminderDevice).where(
                        ReminderDevice.user_id == owner,
                        ReminderDevice.binding == point.binding,
                    )
                )
                if point.binding
                else None
            )
            if device:
                if pref and pref.receiver == device.id:
                    pref.enabled = False
                    pref.receiver = None
                    pref.revision += 1
                    cancel_pending(db, owner)
                db.delete(device)


def run_once(sessions, stamp, client, clock=None):
    current = clock or (lambda: stamp)
    with sessions.begin() as db:
        db.execute(
            update(ReminderPoint)
            .where(ReminderPoint.status == 'pending', ReminderPoint.expires <= stamp)
            .values(status='expired')
        )
        db.execute(
            update(ReminderPoint)
            .where(
                ReminderPoint.status == 'sending',
                ReminderPoint.expires < stamp - timedelta(minutes=5),
            )
            .values(status='unknown')
        )
        cutoff = (stamp - timedelta(days=30)).date()
        db.execute(delete(ReminderPoint).where(ReminderPoint.local_date < cutoff))
        db.execute(delete(ReminderDay).where(ReminderDay.local_date < cutoff))
        owners = list(db.scalars(select(ReminderSettings.user_id).where(ReminderSettings.enabled)))
        receipts = db.execute(
            select(ReminderPoint.user_id, ReminderPoint.id, ReminderPoint.ticket)
            .where(ReminderPoint.status == 'accepted', ReminderPoint.retry_at <= stamp)
            .limit(200)
        ).all()
    for owner in owners:
        claimed = claim(sessions, owner, current())
        if not claimed:
            continue
        point_id, message = claimed
        try:
            result = client.send(message)
        except HTTPError as error:
            log.warning('Reminder send HTTP error (%s, status=%s)', point_id, error.code)
            reason = 'MessageRateExceeded' if error.code == 429 else 'unknown'
            result = {'details': {'error': reason}}
        except (OSError, ValueError, KeyError) as error:
            log.warning('Reminder send transport error (%s, %s)', point_id, type(error).__name__)
            result = {'details': {'error': 'unknown'}}
        save_result(sessions, owner, point_id, result, current())
    for owner, point_id, ticket in receipts:
        try:
            result = client.receipt(ticket)
        except (OSError, ValueError, KeyError) as error:
            log.warning('Reminder receipt error (%s, %s)', point_id, type(error).__name__)
            result = None
        if result:
            save_result(sessions, owner, point_id, result, current(), receipt=True)
        else:
            with sessions.begin() as db:
                point = db.get(ReminderPoint, point_id)
                if point and point.status == 'accepted':
                    point.retry_at = current() + timedelta(minutes=15)
                    if current() - point.scheduled > timedelta(days=1):
                        point.status = 'unknown'


def worker(sessions, once=False):
    client = ExpoPush()
    while True:
        if boolean('RECORD_REMINDERS_ENABLED'):
            try:
                run_once(sessions, now(), client, now)
            except Exception as error:
                log.error('Reminder worker iteration failed (%s)', type(error).__name__)
                if once:
                    raise
        if once:
            return
        time.sleep(30)
