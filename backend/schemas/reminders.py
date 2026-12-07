from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, model_validator


class ScheduleInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    enabled: bool
    timezone: str = Field(max_length=80)
    start: int = Field(ge=0, lt=1440)
    end: int = Field(gt=0, le=1440)
    minimum: int = Field(ge=1, le=8)
    maximum: int = Field(ge=1, le=8)
    revision: int = Field(ge=0)
    receiver: str | None = Field(default=None, max_length=80)

    @model_validator(mode='after')
    def valid_schedule(self):
        try:
            ZoneInfo(self.timezone)
        except (ZoneInfoNotFoundError, ValueError) as error:
            raise ValueError('无效的时区') from error
        if self.minimum > self.maximum or self.end - self.start < self.maximum * 30:
            raise ValueError('请延长时段或减少提醒次数')
        return self


class DeviceInput(BaseModel):
    token: str = Field(
        pattern=r'^(ExpoPushToken|ExponentPushToken)\[[A-Za-z0-9_-]+\]$', max_length=255
    )
    revoke_key: str = Field(min_length=32, max_length=128)


class RevokeInput(BaseModel):
    revoke_key: str = Field(min_length=32, max_length=128)


class SnoozeInput(BaseModel):
    binding: str = Field(max_length=32)
