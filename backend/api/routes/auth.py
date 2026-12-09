import base64
import hashlib
import logging
import secrets
from datetime import timedelta

from fastapi import APIRouter, Request, Response
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from api.dependencies import DB, CurrentUser
from core.errors import APIError, fail
from models import (
    DesktopAuthorization,
    Identity,
    PasswordRecovery,
    SessionToken,
    User,
    now,
)
from schemas.auth import (
    DeleteAccountInput,
    DesktopAuthorizeInput,
    DesktopExchangeInput,
    LoginInput,
    PasswordInput,
    RecoveryConfirm,
    RecoveryInput,
    RefreshInput,
    RegisterInput,
)
from schemas.responses import (
    CodeOutput,
    DesktopExchangeOutput,
    LoginOutput,
    MessageOutput,
    PolicyOutput,
    TokenPairOutput,
    UserOutput,
)
from schemas.users import UserPatch
from services.accounts import (
    change_password,
    delete_user,
    execute_user_cleanup,
    prepare_user_cleanup,
    user_data,
    valid_redirect,
    validate_password_strength,
)
from services.security import (
    claim_refresh,
    create_user,
    digest,
    limit,
    password_user,
    token_pair,
    verify_password,
)

router = APIRouter(prefix='/api/v1/bbtalk', tags=['Auth'])


@router.get('/auth/policy', response_model=PolicyOutput)
def policy(request: Request, response: Response):
    response.headers['Cache-Control'] = 'no-store'
    config = request.app.state.settings
    return {
        'registration_enabled': config.registration_enabled,
        'password_recovery_enabled': config.recovery_enabled,
    }


def authenticate(data, request, db):
    limit(request, 'login', request.app.state.settings.login_rate)
    if not data.username or not data.password:
        fail(400, '用户名和密码不能为空')
    user = password_user(db, data.username, data.password)
    if not user:
        fail(400, '用户名或密码错误')
    return user


@router.post('/auth/token', response_model=LoginOutput)
def token(data: LoginInput, request: Request, db: DB):
    user = authenticate(data, request, db)
    result = {**token_pair(db, user, request.app.state.settings), 'user': user_data(user)}
    db.commit()
    return result


@router.post('/auth/register', status_code=201, response_model=LoginOutput)
def register(data: RegisterInput, request: Request, db: DB):
    config = request.app.state.settings
    limit(request, 'register', config.registration_rate)
    if not config.registration_enabled:
        fail(403, '当前服务未开放注册，请联系管理员', code='registration_disabled')
    username = data.username.strip()
    if not username or not data.password:
        fail(400, '用户名和密码不能为空')
    validate_password_strength(data.password, username)
    try:
        user = create_user(
            db,
            username,
            data.password,
            email=data.email.strip(),
            display_name=data.display_name.strip(),
        )
        result = {**token_pair(db, user, config), 'user': user_data(user)}
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        fail(400, '用户名已存在')


@router.post('/auth/token/refresh', response_model=TokenPairOutput)
def refresh(data: RefreshInput, request: Request, db: DB):
    limit(request, 'refresh', request.app.state.settings.refresh_rate)
    try:
        user = claim_refresh(db, data.refresh, request.app.state.settings)
        result = token_pair(db, user, request.app.state.settings)
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        raise APIError(401, {'detail': 'Token 已失效', 'code': 'token_not_valid'})


@router.post('/auth/token/revoke', response_model=MessageOutput)
def revoke_refresh(data: RefreshInput, request: Request, db: DB, user: CurrentUser):
    if not data.refresh:
        fail(400, 'Refresh Token 不能为空')
    try:
        owner = claim_refresh(db, data.refresh, request.app.state.settings)
        if owner.id != user.id:
            fail(403, '无权注销此令牌')
        db.commit()
        return {'message': 'Token 已加入黑名单，登出成功'}
    except IntegrityError:
        db.rollback()
        fail(400, 'Token 无效')


@router.post('/auth/login', response_model=UserOutput)
def login(data: LoginInput, request: Request, response: Response, db: DB):
    user = authenticate(data, request, db)
    key, csrf = secrets.token_urlsafe(32), secrets.token_hex(32)
    if previous := request.cookies.get('cb_session'):
        db.execute(delete(SessionToken).where(SessionToken.key_hash == digest(previous)))
    db.add(
        SessionToken(
            key_hash=digest(key),
            user_id=user.id,
            credential_version=user.credential_version,
            csrf=csrf,
            expires_at=now() + timedelta(days=14),
        )
    )
    db.commit()
    response.set_cookie(
        'cb_session',
        key,
        max_age=14 * 86400,
        httponly=True,
        samesite='lax',
        secure=request.app.state.settings.cookie_secure,
    )
    response.set_cookie(
        'cb_csrf',
        csrf,
        max_age=14 * 86400,
        samesite='lax',
        secure=request.app.state.settings.cookie_secure,
    )
    return user_data(user)


@router.post('/auth/logout', response_model=MessageOutput)
def logout(request: Request, response: Response, db: DB, user: CurrentUser):
    db.execute(
        delete(SessionToken).where(
            SessionToken.key_hash == digest(request.cookies.get('cb_session', ''))
        )
    )
    db.commit()
    response.delete_cookie('cb_session')
    response.delete_cookie('cb_csrf')
    return {'message': '登出成功'}


@router.get('/user/me', response_model=UserOutput)
def me(user: CurrentUser):
    return user_data(user)


@router.patch('/user/me', response_model=UserOutput)
def edit_me(data: UserPatch, db: DB, user: CurrentUser):
    for name, value in data.model_dump(exclude_unset=True).items():
        setattr(user, name, value)
    db.commit()
    return user_data(user)


@router.post('/user/delete-account', response_model=MessageOutput)
def delete_account(data: DeleteAccountInput, request: Request, db: DB, user: CurrentUser):
    if not password_user(db, user.username, data.password):
        fail(400, '密码错误，请重新输入')
    cleanup_plan = prepare_user_cleanup(db, user, request.app.state.settings)
    delete_user(db, user)
    db.commit()
    execute_user_cleanup(cleanup_plan)
    return {'message': '账号已成功删除'}


@router.post('/user/change-password', response_model=MessageOutput)
def change(data: PasswordInput, request: Request, db: DB, user: CurrentUser):
    limit(request, 'recovery', request.app.state.settings.recovery_rate)
    user = db.scalar(select(User).where(User.id == user.id).with_for_update())
    identity = db.scalar(
        select(Identity).where(Identity.user_id == user.id, Identity.identity_type == 'password')
    )
    if not identity or not verify_password(data.old_password, identity.credential):
        fail(400, '当前密码不正确')
    change_password(db, user, data.new_password)
    db.commit()
    return {'message': '密码已更新，请重新登录'}


def recovery_limits(request, username):
    config = request.app.state.settings
    limit(request, 'recovery', config.recovery_rate)
    limit(request, 'recovery-account', config.recovery_rate, digest(username.strip().casefold()))
    if not config.recovery_enabled:
        fail(503, '当前服务暂未启用邮件找回，请联系服务提供方', code='recovery_disabled')


@router.post('/auth/password/request', response_model=MessageOutput)
def recovery_request(data: RecoveryInput, request: Request, response: Response, db: DB):
    recovery_limits(request, data.username)
    user = db.scalar(select(User).where(User.username == data.username, User.is_active.is_(True)))
    if (
        user
        and user.email.casefold() == data.email.casefold()
        and db.scalar(
            select(Identity.id).where(
                Identity.user_id == user.id, Identity.identity_type == 'password'
            )
        )
    ):
        code = secrets.token_urlsafe(24)
        db.execute(delete(PasswordRecovery).where(PasswordRecovery.user_id == user.id))
        grant = PasswordRecovery(
            user_id=user.id,
            email=user.email,
            credential_version=user.credential_version,
            code_hash=digest(code),
            expires_at=now() + timedelta(minutes=15),
        )
        db.add(grant)
        db.commit()
        try:
            request.app.state.send_recovery_email(user.email, code)
        except Exception:
            logging.getLogger(__name__).warning('Password recovery mail delivery failed')
            db.execute(
                delete(PasswordRecovery).where(
                    PasswordRecovery.user_id == user.id, PasswordRecovery.code_hash == digest(code)
                )
            )
            db.commit()
    response.headers['Cache-Control'] = 'no-store'
    return {
        'message': '如果用户名和邮箱匹配，你将收到恢复邮件。请检查收件箱及垃圾邮件；未收到时可稍后重试或联系服务提供方。'
    }


@router.post('/auth/password/confirm', response_model=MessageOutput)
def recovery_confirm(data: RecoveryConfirm, request: Request, db: DB):
    recovery_limits(request, data.username)
    user = db.scalar(
        select(User)
        .where(User.username == data.username, User.is_active.is_(True))
        .with_for_update()
    )
    grant = (
        db.scalar(
            select(PasswordRecovery).where(
                PasswordRecovery.user_id == user.id,
                PasswordRecovery.code_hash == digest(data.code),
                PasswordRecovery.expires_at > now(),
            )
        )
        if user
        else None
    )
    if (
        not grant
        or grant.email != user.email
        or grant.credential_version != user.credential_version
    ):
        fail(400, '恢复码无效或已过期，请重新申请')
    count = db.execute(
        delete(PasswordRecovery).where(
            PasswordRecovery.id == grant.id, PasswordRecovery.code_hash == digest(data.code)
        )
    ).rowcount
    if count != 1:
        fail(400, '恢复码已使用，请重新申请')
    change_password(db, user, data.new_password)
    db.commit()
    return {'message': '密码已重置，请使用新密码登录'}


@router.post('/auth/desktop/authorize', response_model=CodeOutput)
def authorize(
    data: DesktopAuthorizeInput, request: Request, response: Response, db: DB, user: CurrentUser
):
    limit(request, 'login', request.app.state.settings.login_rate)
    challenge, redirect = data.code_challenge, data.redirect_uri
    if not valid_redirect(redirect):
        fail(400, '授权请求无效，请从桌面端重新发起')
    code = secrets.token_urlsafe(32)
    db.execute(delete(DesktopAuthorization).where(DesktopAuthorization.expires_at < now()))
    db.add(
        DesktopAuthorization(
            code_hash=digest(code),
            user_id=user.id,
            challenge=challenge,
            redirect_uri=redirect,
            expires_at=now() + timedelta(minutes=2),
        )
    )
    db.commit()
    response.headers.update({'Cache-Control': 'no-store', 'Pragma': 'no-cache'})
    return {'code': code}


@router.post('/auth/desktop/exchange', response_model=DesktopExchangeOutput)
def exchange(data: DesktopExchangeInput, request: Request, response: Response, db: DB):
    limit(request, 'login', request.app.state.settings.login_rate)
    code, verifier, redirect = data.code, data.code_verifier, data.redirect_uri
    if not valid_redirect(redirect):
        fail(400, '授权码无效或已过期')
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
    )
    claimed = db.execute(
        update(DesktopAuthorization)
        .where(
            DesktopAuthorization.code_hash == digest(code),
            DesktopAuthorization.challenge == challenge,
            DesktopAuthorization.redirect_uri == redirect,
            DesktopAuthorization.expires_at > now(),
            DesktopAuthorization.consumed.is_(False),
        )
        .values(consumed=True)
    ).rowcount
    if claimed != 1:
        fail(400, '授权码无效或已过期')
    grant = db.get(DesktopAuthorization, digest(code))
    user = db.get(User, grant.user_id)
    if not user or not user.is_active:
        fail(400, '授权码无效或已过期')
    result = {**token_pair(db, user, request.app.state.settings), 'username': user.username}
    db.commit()
    response.headers.update({'Cache-Control': 'no-store', 'Pragma': 'no-cache'})
    return result
