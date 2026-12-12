import base64
import hashlib
import secrets
from datetime import timedelta

from fastapi import APIRouter, Request, Response
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from api.dependencies import DB, CurrentUser
from core.errors import APIError, fail
from models import (
    DesktopAuthorization,
    EmailCode,
    Identity,
    SessionToken,
    User,
    now,
)
from schemas.auth import (
    ChangeEmailConfirmInput,
    ChangeEmailSendCodeInput,
    DeleteAccountInput,
    DesktopAuthorizeInput,
    DesktopExchangeInput,
    EmailCodeLoginInput,
    EmailCodeSendInput,
    LoginInput,
    PasswordInput,
    PasswordResetInput,
    RefreshInput,
    RegisterInput,
)
from schemas.responses import (
    CodeOutput,
    DesktopExchangeOutput,
    EmailCodeSendOutput,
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
from services.email_codes import (
    EMAIL_CODE_COOLDOWN_SECONDS,
    issue_email_code,
    normalize_email,
    validate_email,
    verify_and_consume_email_code,
)
from services.security import (
    claim_refresh,
    create_user,
    digest,
    limit,
    password_user_by_email,
    token_pair,
    verify_password,
    verify_user_password,
)

router = APIRouter(prefix='/api/v1/bbtalk', tags=['Auth'])


@router.get('/auth/policy', response_model=PolicyOutput)
def policy(request: Request, response: Response):
    response.headers['Cache-Control'] = 'no-store'
    config = request.app.state.settings
    return {
        'registration_enabled': config.registration_enabled,
        'email_code_enabled': config.email_code_enabled,
        'email_verification_required': config.email_verification_required,
        'password_recovery_enabled': config.recovery_enabled,
    }


@router.post('/auth/email-code/send', response_model=EmailCodeSendOutput)
def send_auth_code(data: EmailCodeSendInput, request: Request, response: Response, db: DB):
    config = request.app.state.settings
    limit(request, 'email_code', config.email_code_rate)
    email = validate_email(data.email)
    if not config.email_code_enabled:
        fail(503, '当前服务未配置邮件发送，暂无法使用邮箱验证码', code='email_auth_disabled')
    response.headers['Cache-Control'] = 'no-store'
    if data.purpose == 'register':
        if not config.registration_enabled:
            fail(403, '当前服务未开放注册，请联系管理员', code='registration_disabled')
        if db.scalar(select(User.id).where(User.email == email)):
            fail(400, '该邮箱已注册，请直接登录', code='email_already_exists')
        issue_email_code(
            db,
            config,
            email=email,
            purpose='register',
            user_id=None,
            sender=request.app.state.send_email,
        )
        return {
            'message': '验证码已发送，请查收邮件（10 分钟内有效）',
            'cooldown_seconds': EMAIL_CODE_COOLDOWN_SECONDS,
        }
    if data.purpose == 'reset_password' and not config.recovery_enabled:
        fail(503, '当前服务暂未启用邮件找回，请联系服务提供方', code='recovery_disabled')
    user = db.scalar(select(User).where(User.email == email, User.is_active.is_(True)))
    if user is not None:
        issue_email_code(
            db,
            config,
            email=email,
            purpose=data.purpose,
            user_id=user.id,
            sender=request.app.state.send_email,
        )
    return {
        'message': '验证码已发送，如该邮箱已注册请查收邮件（10 分钟内有效）',
        'cooldown_seconds': EMAIL_CODE_COOLDOWN_SECONDS,
    }


def authenticate(data, request, db):
    limit(request, 'login', request.app.state.settings.login_rate)
    email = normalize_email(data.email)
    if not email or not data.password:
        fail(400, '邮箱和密码不能为空')
    user = password_user_by_email(db, email, data.password)
    if not user:
        fail(401, '邮箱或密码错误', code='invalid_credentials')
    return user


@router.post('/auth/token', response_model=LoginOutput)
def token(data: LoginInput, request: Request, db: DB):
    user = authenticate(data, request, db)
    result = {**token_pair(db, user, request.app.state.settings), 'user': user_data(user)}
    db.commit()
    return result


@router.post('/auth/token/code', response_model=LoginOutput)
def token_by_code(data: EmailCodeLoginInput, request: Request, db: DB):
    config = request.app.state.settings
    limit(request, 'login', config.login_rate)
    if not config.email_code_enabled:
        fail(503, '当前服务未配置邮件发送，暂无法使用验证码登录', code='email_auth_disabled')
    email = normalize_email(data.email)
    code = data.code.strip()
    if not email or not code:
        fail(401, '验证码无效或已过期', code='invalid_code')
    user = db.scalar(select(User).where(User.email == email, User.is_active.is_(True)))
    if user is None:
        fail(401, '验证码无效或已过期', code='invalid_code')
    verify_and_consume_email_code(
        db,
        config,
        email=email,
        purpose='login',
        code=code,
        user_id=user.id,
        error_status=401,
        error_code='invalid_code',
        error_message='验证码无效或已过期',
    )
    user.last_login = now()
    result = {**token_pair(db, user, config), 'user': user_data(user)}
    db.commit()
    return result


@router.post('/auth/register', status_code=201, response_model=LoginOutput)
def register(data: RegisterInput, request: Request, db: DB):
    config = request.app.state.settings
    limit(request, 'register', config.registration_rate)
    if not config.registration_enabled:
        fail(403, '当前服务未开放注册，请联系管理员', code='registration_disabled')
    if config.email_verification_required and not config.email_code_enabled:
        fail(503, '当前服务未配置邮件发送，暂无法注册', code='email_auth_disabled')
    email = validate_email(data.email)
    if not data.password:
        fail(400, '邮箱和密码不能为空')
    validate_password_strength(data.password, email)
    if db.scalar(select(User.id).where(User.email == email)):
        fail(400, '该邮箱已注册，请直接登录', code='email_already_exists')
    is_verified = False
    if config.email_verification_required:
        if not data.code.strip():
            fail(400, '请输入邮箱验证码', code='invalid_code')
        verify_and_consume_email_code(
            db,
            config,
            email=email,
            purpose='register',
            code=data.code,
            error_status=400,
            error_code='invalid_code',
        )
        is_verified = True
    try:
        user = create_user(
            db,
            email,
            data.password,
            display_name=data.display_name.strip(),
            is_verified=is_verified,
        )
        result = {**token_pair(db, user, config), 'user': user_data(user)}
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        fail(400, '该邮箱已注册，请直接登录', code='email_already_exists')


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


@router.post('/user/email/send-code', response_model=EmailCodeSendOutput)
def send_change_email_code(
    data: ChangeEmailSendCodeInput, request: Request, db: DB, user: CurrentUser
):
    config = request.app.state.settings
    limit(request, 'recovery', config.recovery_rate)
    if not config.email_code_enabled:
        fail(503, '当前服务未配置邮件发送，暂无法更换邮箱', code='email_auth_disabled')
    if not data.password or not verify_user_password(db, user, data.password):
        fail(400, '当前密码不正确', code='invalid_password')
    new_email = validate_email(data.new_email)
    if new_email == normalize_email(user.email):
        fail(400, '新邮箱不能与当前邮箱相同', code='same_email')
    if db.scalar(select(User.id).where(User.email == new_email, User.id != user.id)):
        fail(400, '该邮箱已被其他账号使用', code='email_already_exists')
    issue_email_code(
        db,
        config,
        email=new_email,
        purpose='change_email',
        user_id=user.id,
        sender=request.app.state.send_email,
    )
    return {
        'message': '验证码已发送至新邮箱，请查收（10 分钟内有效）',
        'cooldown_seconds': EMAIL_CODE_COOLDOWN_SECONDS,
    }


@router.post('/user/email/confirm', response_model=UserOutput)
def confirm_change_email(
    data: ChangeEmailConfirmInput, request: Request, db: DB, user: CurrentUser
):
    config = request.app.state.settings
    limit(request, 'recovery', config.recovery_rate)
    if config.email_verification_required and not config.email_code_enabled:
        fail(503, '当前服务未配置邮件发送，暂无法更换邮箱', code='email_auth_disabled')
    new_email = validate_email(data.new_email)
    if new_email == normalize_email(user.email):
        fail(400, '新邮箱不能与当前邮箱相同', code='same_email')
    if config.email_verification_required:
        if not data.code.strip():
            fail(400, '请输入邮箱验证码', code='invalid_code')
        verify_and_consume_email_code(
            db,
            config,
            email=new_email,
            purpose='change_email',
            code=data.code,
            user_id=user.id,
            error_status=400,
            error_code='invalid_code',
        )
        verified = True
    else:
        if not data.password or not verify_user_password(db, user, data.password):
            fail(400, '当前密码不正确', code='invalid_password')
        verified = False
    locked_user = db.scalar(select(User).where(User.id == user.id).with_for_update())
    if db.scalar(select(User.id).where(User.email == new_email, User.id != locked_user.id)):
        db.rollback()
        fail(400, '该邮箱已被其他账号使用', code='email_already_exists')
    identity = db.scalar(
        select(Identity)
        .where(Identity.user_id == locked_user.id, Identity.identity_type == 'password')
        .with_for_update()
    )
    locked_user.email = new_email
    if identity is not None:
        identity.identifier = new_email
        identity.is_verified = verified
    db.execute(
        delete(EmailCode).where(
            EmailCode.user_id == locked_user.id, EmailCode.purpose == 'change_email'
        )
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        fail(400, '该邮箱已被其他账号使用', code='email_already_exists')
    db.refresh(locked_user)
    return user_data(locked_user)


@router.post('/user/delete-account', response_model=MessageOutput)
def delete_account(data: DeleteAccountInput, request: Request, db: DB, user: CurrentUser):
    if not verify_user_password(db, user, data.password):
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


@router.post('/auth/password/reset', response_model=MessageOutput)
def reset_password(data: PasswordResetInput, request: Request, db: DB):
    config = request.app.state.settings
    limit(request, 'recovery', config.recovery_rate)
    if not config.recovery_enabled:
        fail(503, '当前服务暂未启用邮件找回，请联系服务提供方', code='recovery_disabled')
    email = validate_email(data.email)
    limit(request, 'recovery-account', config.recovery_rate, digest(email))
    validate_password_strength(data.new_password, email)
    if not data.code.strip():
        fail(400, '验证码无效或已过期', code='invalid_code')
    user = db.scalar(select(User).where(User.email == email, User.is_active.is_(True)).with_for_update())
    if user is None:
        fail(400, '验证码无效或已过期', code='invalid_code')
    verify_and_consume_email_code(
        db,
        config,
        email=email,
        purpose='reset_password',
        code=data.code,
        user_id=user.id,
        error_status=400,
        error_code='invalid_code',
        error_message='验证码无效或已过期',
    )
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
    result = {
        **token_pair(db, user, request.app.state.settings),
        'email': user.email,
        'display_name': user.display_name,
        'username': user.username,
    }
    db.commit()
    response.headers.update({'Cache-Control': 'no-store', 'Pragma': 'no-cache'})
    return result
