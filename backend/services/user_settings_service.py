"""用户设置业务服务：设置响应构建、权限判断、按变更凭据验证与更新/加密业务逻辑。"""

from collections.abc import Callable
from typing import Any

from fastapi import HTTPException, status

from models.user import (
    LLMProvider,
    STTProvider,
    SubscriptionTier,
    TTSProvider,
    User,
    UserSettings,
)
from schemas.user import UserSettingsResponse, UserSettingsUpdate
from services.validation_service import (
    ProviderValidationResult,
    ProviderValidationService,
)
from utils.crypto import (
    DecryptedCredential,
    EncryptedCredential,
    decrypt_api_key,
    encrypt_api_key,
)
from voice_presets import platform_verified, saved_preset


def get_key_status(has_key: bool, is_valid: bool | None) -> str:
    """根据密钥是否存在及验证状态计算三态状态字符串。"""
    if not has_key:
        return "unconfigured"
    if is_valid is False:
        return "error"
    if is_valid is True:
        return "verified"
    return "unconfigured"


def decrypt_and_rotate(
    row: UserSettings,
    prefix: str,
    *,
    decrypt_fn: Callable[[str, str | None], DecryptedCredential] | None = None,
    encrypt_fn: Callable[[str], EncryptedCredential] | None = None,
) -> str | None:
    """读取某个凭据；旧版本被使用时立即改写为 active key。"""
    ciphertext = getattr(row, f"encrypted_{prefix}_key")
    if not ciphertext:
        return None
    _decrypt = decrypt_fn if decrypt_fn is not None else decrypt_api_key
    _encrypt = encrypt_fn if encrypt_fn is not None else encrypt_api_key
    decrypted = _decrypt(ciphertext, getattr(row, f"{prefix}_key_version"))
    if decrypted.needs_rotation:
        encrypted = _encrypt(decrypted.plaintext)
        setattr(row, f"encrypted_{prefix}_key", encrypted.ciphertext)
        setattr(row, f"{prefix}_key_version", encrypted.key_version)
    return decrypted.plaintext


def as_validation_result(
    result: ProviderValidationResult | bool,
) -> ProviderValidationResult:
    """兼容测试替身，生产实现始终返回分类结果。"""
    if isinstance(result, ProviderValidationResult):
        return result
    return ProviderValidationResult(
        bool(result), "verified" if result else "provider_error"
    )


def build_user_settings_response(
    row: UserSettings | None, tier: str
) -> UserSettingsResponse:
    """从数据库 UserSettings 对象与订阅等级构建 UserSettingsResponse 响应结构。"""
    if row is None:
        return UserSettingsResponse(subscription_tier=tier)

    has_stt = row.encrypted_stt_key is not None
    has_llm = row.encrypted_llm_key is not None
    has_tts = row.encrypted_tts_key is not None

    preset = saved_preset(row)
    has_platform = preset != "custom" and bool(
        getattr(row, "encrypted_platform_key", None)
    )
    platform_valid = has_platform and platform_verified(row)
    return UserSettingsResponse(
        voice_revision=_stored_revision(row),
        voice_preset=preset,
        has_platform_key=has_platform,
        platform_status=get_key_status(has_platform, platform_valid),
        is_custom_mode=row.is_custom_mode,
        is_custom_verified=row.is_custom_verified
        and (preset == "custom" or platform_valid),
        subscription_tier=tier,
        theme=row.theme if getattr(row, "theme", None) else "warm",
        stt_provider=row.stt_provider.value if row.stt_provider else None,
        llm_provider=row.llm_provider.value if row.llm_provider else None,
        llm_model=row.llm_model,
        tts_provider=row.tts_provider.value if row.tts_provider else None,
        has_stt_key=has_stt,
        has_llm_key=has_llm,
        has_tts_key=has_tts,
        stt_status=get_key_status(has_stt, getattr(row, "stt_is_valid", None)),
        llm_status=get_key_status(has_llm, getattr(row, "llm_is_valid", None)),
        tts_status=get_key_status(has_tts, getattr(row, "tts_is_valid", None)),
    )


def validate_custom_mode_permission(
    user_obj: User | None, is_custom_mode: bool | None
) -> None:
    """鉴权：只有非 free 用户才能关闭 is_custom_mode。"""
    if is_custom_mode is False:
        if user_obj and user_obj.subscription_tier == SubscriptionTier.free:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Free tier users cannot disable custom mode.",
            )


_ROLES = ("stt", "llm", "tts")
_ROLE_FIELDS = {
    "stt_provider",
    "llm_provider",
    "tts_provider",
    "llm_model",
    "stt_key",
    "llm_key",
    "tts_key",
}


def _stored_revision(row: UserSettings) -> int:
    # A first insert receives its SQLAlchemy defaults only at flush.
    return getattr(row, "voice_revision", None) or 0


def _writes_voice_settings(body: UserSettingsUpdate) -> bool:
    return any(
        getattr(body, field) is not None
        for field in body.model_fields_set - {"theme", "voice_revision"}
    )


def check_voice_revision(row: UserSettings, body: UserSettingsUpdate) -> None:
    """Compare after locking and refreshing. Omitted versions start at zero."""
    if (
        not _writes_voice_settings(body)
        and "voice_revision" not in body.model_fields_set
    ):
        return
    if body.voice_revision != _stored_revision(row):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "voice_settings_conflict"},
        )


def _reject(failures: dict[str, str]) -> None:
    raise HTTPException(
        status_code=422,
        detail={"code": "provider_key_validation_failed", "providers": failures},
    )


def _check_update_target(row: UserSettings, body: UserSettingsUpdate) -> str:
    """Reject ambiguous writes before validation, encryption or any upstream I/O."""
    check_voice_revision(row, body)
    # Old clients can submit an earlier provider's draft even with an explicit
    # provider. Never probe that draft, including first saves and same-provider PUTs.
    if body.llm_key is not None and (
        body.is_custom_mode is not True
        or body.voice_preset != "custom"
        or body.llm_provider is None
    ):
        raise HTTPException(
            status_code=422,
            detail={
                "code": "voice_client_update_required",
                "message": "请更新客户端后重新选择供应商并输入密钥。",
            },
        )
    current = saved_preset(row)
    target = body.voice_preset or current
    role_fields = body.model_fields_set & _ROLE_FIELDS

    if body.is_custom_mode is False and (
        role_fields or body.voice_preset is not None or body.platform_key is not None
    ):
        _reject({"platform": "conflicting_settings"})
    if body.voice_preset is not None and body.is_custom_mode is not True:
        _reject({"platform": "conflicting_settings"})
    if body.platform_key is not None and body.voice_preset in (None, "custom"):
        _reject({"platform": "missing_provider"})
    if (
        current != "custom"
        and body.voice_preset is None
        and (role_fields or body.is_custom_mode is True)
    ):
        _reject({"platform": "preset_required"})
    if target != "custom":
        if body.platform_key is not None and (
            not body.platform_key.isascii()
            or not body.platform_key.isprintable()
            or " " in body.platform_key
        ):
            _reject({"platform": "invalid_key"})
        if role_fields:
            _reject({"platform": "conflicting_settings"})
        if (
            body.voice_preset
            and body.platform_key is None
            and (current != target or not platform_verified(row))
        ):
            _reject({"platform": "missing_key"})
        return target

    if current != "custom" and not all(
        getattr(body, f"{role}_provider") for role in _ROLES
    ):
        _reject({"platform": "custom_settings_required"})
    for role in _ROLES:
        requested = getattr(body, f"{role}_provider")
        previous = getattr(row, f"{role}_provider")
        if (
            requested is not None
            and requested != getattr(previous, "value", previous)
            and getattr(body, f"{role}_key") is None
            and getattr(row, f"encrypted_{role}_key") is not None
        ):
            _reject({role: "missing_key"})
    return target


async def validate_provider_keys(
    row: UserSettings,
    body: UserSettingsUpdate,
    *,
    decrypt_fn: Callable[[str, str | None], DecryptedCredential] | None = None,
    encrypt_fn: Callable[[str], EncryptedCredential] | None = None,
    validation_service: type[ProviderValidationService] | Any = None,
) -> tuple[bool, bool, bool]:
    """Only explicitly supplied, provider-bound keys may reach a validation call."""
    service = validation_service or ProviderValidationService
    target = _check_update_target(row, body)
    valid = {role: bool(getattr(row, f"{role}_is_valid", False)) for role in _ROLES}
    pending: list[tuple[str, str, str]] = []
    if target != "custom":
        if body.platform_key is not None:
            pending.append(("platform", target, body.platform_key))
    else:
        for role in _ROLES:
            previous = getattr(row, f"{role}_provider")
            old_id = getattr(previous, "value", previous)
            provider = getattr(body, f"{role}_provider") or old_id
            key = getattr(body, f"{role}_key")
            if provider != old_id:
                valid[role] = False
            if key is not None:
                if not provider:
                    _reject({role: "missing_provider"})
                pending.append((role, provider, key))
            elif saved_preset(row) != "custom" and (
                not valid[role] or not getattr(row, f"encrypted_{role}_key")
            ):
                _reject({role: "missing_key"})

    if pending:
        results = await service.validate_parallel(pending)
        failures = {}
        for role, _, _ in pending:
            result = as_validation_result(results.get(role, False))
            if not result.ok:
                failures[role] = result.code
            elif role != "platform":
                valid[role] = True
        if failures:
            _reject(failures)
    return valid["stt"], valid["llm"], valid["tts"]


def apply_settings_update(
    row: UserSettings,
    body: UserSettingsUpdate,
    stt_valid: bool,
    llm_valid: bool,
    tts_valid: bool,
    *,
    encrypt_fn: Callable[[str], EncryptedCredential] | None = None,
) -> None:
    """按请求更新 UserSettings 行属性并加密存放 API key。"""
    _encrypt = encrypt_fn if encrypt_fn is not None else encrypt_api_key

    target = _check_update_target(row, body)
    # Prepare the full batch before touching the locked row. Even a local
    # encryption failure must leave the original revision and credentials intact.
    roles = _ROLES if target == "custom" else ("platform",)
    replacements = {
        role: _encrypt(key)
        for role in roles
        if (key := getattr(body, f"{role}_key")) is not None
    }
    for role, encrypted in replacements.items():
        setattr(row, f"encrypted_{role}_key", encrypted.ciphertext)
        setattr(row, f"{role}_key_version", encrypted.key_version)
    if _writes_voice_settings(body):
        row.voice_revision = body.voice_revision + 1
    if body.is_custom_mode is not None:
        row.is_custom_mode = body.is_custom_mode
    if body.theme is not None:
        row.theme = body.theme

    if target != "custom":
        if "platform" in replacements:
            row.platform_is_valid = True
            row.voice_preset = target
        if body.voice_preset is not None:
            row.is_custom_verified = platform_verified(row)
        return

    if body.voice_preset is None and not any(
        getattr(body, field) is not None for field in _ROLE_FIELDS - {"llm_model"}
    ):
        # Preferences must not re-enable a combination disabled on rollback.
        if body.llm_model is not None:
            row.llm_model = body.llm_model
        return
    if body.voice_preset == "custom":
        row.voice_preset = "custom"
        row.encrypted_platform_key = None
        row.platform_key_version = None
        row.platform_is_valid = False
    row.stt_is_valid = stt_valid
    row.llm_is_valid = llm_valid
    row.tts_is_valid = tts_valid
    row.is_custom_verified = bool(stt_valid and llm_valid and tts_valid)

    if body.stt_provider is not None:
        row.stt_provider = STTProvider(body.stt_provider)
    if body.llm_provider is not None:
        if row.llm_provider != body.llm_provider:
            # A stale client may submit the old model along with the new provider.
            row.llm_model = body.llm_model if body.llm_model != row.llm_model else None
            if body.llm_key is None:
                row.llm_key_version = None
        elif body.llm_model is not None:
            row.llm_model = body.llm_model
        row.llm_provider = LLMProvider(body.llm_provider)
    elif body.llm_model is not None:
        row.llm_model = body.llm_model
    if body.tts_provider is not None:
        row.tts_provider = TTSProvider(body.tts_provider)


class UserSettingsService:
    """用户设置领域服务无状态命名空间。"""

    get_key_status = staticmethod(get_key_status)
    decrypt_and_rotate = staticmethod(decrypt_and_rotate)
    as_validation_result = staticmethod(as_validation_result)
    build_user_settings_response = staticmethod(build_user_settings_response)
    check_voice_revision = staticmethod(check_voice_revision)
    validate_custom_mode_permission = staticmethod(validate_custom_mode_permission)
    validate_provider_keys = staticmethod(validate_provider_keys)
    apply_settings_update = staticmethod(apply_settings_update)
