from hashlib import sha256
from hmac import compare_digest
from typing import Annotated

from fastapi import APIRouter, HTTPException, Path
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from api.dependencies import DB, CurrentUser
from api.routes.welcome import WriteUser
from core.config import boolean
from models import now, uid
from models.reminders import ReminderDevice, ReminderSettings
from models.reminders import ReminderPoint
from schemas.reminders import DeviceInput, RevokeInput, ScheduleInput, SnoozeInput
from services.reminder_due import snooze
from services.reminder_state import cancel_pending, get_day, lock_owner

router = APIRouter(prefix='/api/v1/bbtalk/reminders', tags=['Reminders'])
Installation = Annotated[str, Path(min_length=16, max_length=80, pattern=r'^[A-Za-z0-9_-]+$')]


def config(row):
    if not row:
        return dict(
            enabled=False,
            timezone='UTC',
            start=540,
            end=1260,
            minimum=2,
            maximum=4,
            revision=0,
            receiver=None,
        )
    return {key: getattr(row, key) for key in ScheduleInput.model_fields}


@router.get('/settings')
def read_settings(db: DB, user: CurrentUser):
    return config(db.get(ReminderSettings, user.id)) | {'delivery_enabled': boolean('RECORD_REMINDERS_ENABLED')}


@router.put('/settings')
def save_settings(data: ScheduleInput, db: DB, user: WriteUser):
    row = db.get(ReminderSettings, user.id)
    if (row.revision if row else 0) != data.revision:
        raise HTTPException(409, '设置已更新，请重新载入')
    receiver = data.receiver or (row.receiver if row else None)
    device = db.get(ReminderDevice, receiver) if receiver else None
    if data.enabled and (not device or device.user_id != user.id):
        raise HTTPException(422, '请先在接收设备上开启通知')
    if not row:
        row = ReminderSettings(user_id=user.id)
        db.add(row)
    for key, value in data.model_dump(exclude={'revision', 'receiver'}).items():
        setattr(row, key, value)
    row.revision = data.revision + 1
    row.changed = now()
    row.receiver = receiver if data.enabled else None
    cancel_pending(db, user.id)
    get_day(db, row, row.changed)
    db.commit()
    return config(row)


def revoke(db, device):
    pref = db.get(ReminderSettings, device.user_id)
    if pref and pref.receiver == device.id:
        pref.receiver = None
        pref.enabled = False
        pref.revision += 1
        cancel_pending(db, device.user_id)
    db.delete(device)


@router.put('/devices/{installation_id}')
def register(installation_id: Installation, data: DeviceInput, db: DB, user: WriteUser):
    digest = sha256(data.revoke_key.encode()).hexdigest()
    stale = db.scalar(
        select(ReminderDevice).where(
            ReminderDevice.token == data.token, ReminderDevice.id != installation_id
        )
    )
    if stale and stale.user_id != user.id:
        other = stale.user_id
        db.rollback()
        for owner_id in sorted((user.id, other)):
            lock_owner(db, owner_id)
        stale = db.scalar(
            select(ReminderDevice).where(
                ReminderDevice.token == data.token, ReminderDevice.id != installation_id
            )
        )
        if stale and stale.user_id not in (user.id, other):
            raise HTTPException(409, '设备仍绑定到另一个会话，请先完成解绑')
    device = db.get(ReminderDevice, installation_id)
    if device and (device.user_id != user.id or not compare_digest(device.revoke_hash, digest)):
        raise HTTPException(404)
    if stale:
        revoke(db, stale)
        db.flush()
    if not device:
        device = ReminderDevice(id=installation_id, user_id=user.id, revoke_hash=digest)
        db.add(device)
    if device.token != data.token:
        device.binding = uid()
    device.token = data.token
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, '设备仍绑定到另一个会话，请先完成解绑') from None
    return {'binding': device.binding}


@router.post('/occurrences/{point_id}/snooze')
def delay(point_id: str, data: SnoozeInput, db: DB, user: WriteUser):
    pref = db.get(ReminderSettings, user.id)
    point = db.get(ReminderPoint, point_id)
    device = db.get(ReminderDevice, pref.receiver) if pref and pref.receiver else None
    if (
        not device
        or not point
        or point.user_id != user.id
        or device.binding != data.binding
        or point.binding != data.binding
        or point.status not in ('sending', 'accepted', 'confirmed', 'unknown')
    ):
        raise HTTPException(404)
    result = snooze(db, pref, point, now())
    db.commit()
    return {'result': result}


@router.delete('/devices/{installation_id}')
def remove(installation_id: Installation, db: DB, user: WriteUser):
    device = db.get(ReminderDevice, installation_id)
    if device and device.user_id != user.id:
        raise HTTPException(404)
    if device:
        revoke(db, device)
    db.commit()
    return {'removed': True}


@router.post('/devices/{installation_id}/revoke')
def revoke_offline(installation_id: Installation, data: RevokeInput, db: DB):
    device = db.get(ReminderDevice, installation_id)
    if device and compare_digest(device.revoke_hash, sha256(data.revoke_key.encode()).hexdigest()):
        owner = device.user_id
        db.rollback()
        lock_owner(db, owner)
        device = db.get(ReminderDevice, installation_id)
        if device and compare_digest(
            device.revoke_hash, sha256(data.revoke_key.encode()).hexdigest()
        ):
            revoke(db, device)
        db.commit()
    return {'removed': True}
