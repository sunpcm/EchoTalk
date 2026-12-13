"""用户设置相关 Pydantic 请求/响应模型。"""

from typing import Literal

from pydantic import BaseModel, Field, field_validator

VoicePreset = Literal["custom", "siliconflow", "openrouter"]


class VoiceRevisionConflict(BaseModel):
    code: Literal["voice_settings_conflict"]


class SettingsConflictResponse(BaseModel):
    detail: VoiceRevisionConflict


class VoiceClientUpdate(BaseModel):
    code: Literal["voice_client_update_required"]
    message: str


class ProviderValidationFailure(BaseModel):
    code: Literal["provider_key_validation_failed"]
    providers: dict[str, str]


class SettingsValidationResponse(BaseModel):
    detail: Literal["Invalid settings."] | VoiceClientUpdate | ProviderValidationFailure


class UserSettingsUpdate(BaseModel):
    """PUT /api/user/settings 请求体。所有字段可选，仅更新提供的字段。"""

    model_config = {"extra": "forbid"}

    voice_revision: int = Field(default=0, strict=True, ge=0)
    voice_preset: VoicePreset | None = None
    platform_key: str | None = Field(
        default=None, repr=False, json_schema_extra={"writeOnly": True}
    )
    is_custom_mode: bool | None = Field(default=None, strict=True)
    theme: Literal["warm", "cool", "dark"] | None = None

    stt_provider: Literal["deepgram"] | None = None
    llm_provider: Literal["siliconflow", "openrouter"] | None = None
    llm_model: str | None = Field(default=None, max_length=100)
    tts_provider: Literal["cartesia"] | None = None

    # 明文 Key，后端加密后入库
    stt_key: str | None = Field(default=None, repr=False)
    llm_key: str | None = Field(default=None, repr=False)
    tts_key: str | None = Field(default=None, repr=False)

    @field_validator("platform_key", "stt_key", "llm_key", "tts_key")
    @classmethod
    def key_must_not_be_empty(cls, v: str | None) -> str | None:
        """校验 Key 不为空字符串（允许 None 表示不更新）。"""
        if v is not None and len(v.strip()) == 0:
            raise ValueError("API Key 不能为空字符串")
        if v is not None and any(c in v for c in ("\n", "\r", "\x00")):
            raise ValueError("API Key 格式不安全")
        return v.strip() if v is not None else None

    @field_validator("llm_model")
    @classmethod
    def model_must_not_be_empty(cls, v: str | None) -> str | None:
        """校验模型名不为空字符串。"""
        if v is not None and len(v.strip()) == 0:
            raise ValueError("模型名称不能为空字符串")
        return v.strip() if v is not None else None


class UserSettingsResponse(BaseModel):
    """GET /api/user/settings 响应体。密钥仅返回布尔标识，绝不暴露明文。"""

    voice_revision: int = Field(default=0, strict=True, ge=0)
    voice_preset: VoicePreset = "custom"
    has_platform_key: bool = False
    platform_status: Literal["verified", "error", "unconfigured"] = "unconfigured"
    is_custom_mode: bool = True
    is_custom_verified: bool = False
    subscription_tier: str = "free"
    theme: Literal["warm", "cool", "dark"] = "warm"

    stt_provider: str | None = None
    llm_provider: str | None = None
    llm_model: str | None = None
    tts_provider: str | None = None

    has_stt_key: bool = False
    has_llm_key: bool = False
    has_tts_key: bool = False

    stt_status: Literal["verified", "error", "unconfigured"] = "unconfigured"
    llm_status: Literal["verified", "error", "unconfigured"] = "unconfigured"
    tts_status: Literal["verified", "error", "unconfigured"] = "unconfigured"

    model_config = {"from_attributes": True}
