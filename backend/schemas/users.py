from pydantic import Field

from schemas.base import Input


class UserPatch(Input):
    display_name: str = Field(default='', max_length=150)
    avatar: str = Field(default='', max_length=200)
    bio: str = ''
