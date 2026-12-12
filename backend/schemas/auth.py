from typing import Literal

from pydantic import Field

from schemas.base import Input


class LoginInput(Input):
    email: str = Field(default='', max_length=254)
    password: str = Field(default='', max_length=4096)


class EmailCodeSendInput(Input):
    email: str = Field(default='', max_length=254)
    purpose: Literal['register', 'login', 'reset_password']


class EmailCodeLoginInput(Input):
    email: str = Field(default='', max_length=254)
    code: str = Field(default='', max_length=16)


class RegisterInput(Input):
    email: str = Field(default='', max_length=254)
    password: str = Field(default='', max_length=4096)
    code: str = Field(default='', max_length=16)
    display_name: str = Field(default='', max_length=150)


class RefreshInput(Input):
    refresh: str = ''


class PasswordInput(Input):
    new_password: str = Field(min_length=8, max_length=128)
    old_password: str = ''


class PasswordResetInput(Input):
    email: str = Field(default='', max_length=254)
    code: str = Field(default='', max_length=16)
    new_password: str = Field(default='', max_length=4096)


class ChangeEmailSendCodeInput(Input):
    new_email: str = Field(default='', max_length=254)
    password: str = Field(default='', max_length=4096)


class ChangeEmailConfirmInput(Input):
    new_email: str = Field(default='', max_length=254)
    code: str = Field(default='', max_length=16)
    password: str = Field(default='', max_length=4096)


class DeleteAccountInput(Input):
    password: str = Field(min_length=1, max_length=4096)


class DesktopAuthorizeInput(Input):
    code_challenge: str = Field(pattern=r'^[A-Za-z0-9_-]{43}$')
    code_challenge_method: Literal['S256']
    redirect_uri: str = Field(min_length=1, max_length=2048)


class DesktopExchangeInput(Input):
    code: str = Field(pattern=r'^[A-Za-z0-9_-]{43}$')
    code_verifier: str = Field(pattern=r'^[A-Za-z0-9._~-]{43,128}$')
    redirect_uri: str = Field(min_length=1, max_length=2048)
