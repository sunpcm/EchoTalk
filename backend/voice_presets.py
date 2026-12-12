"""Single-platform presets are separate from the three custom role catalogs."""

from types import MappingProxyType
from typing import Any

PLATFORM_MODELS = MappingProxyType(
    {
        "siliconflow": "Qwen/Qwen2.5-7B-Instruct",
        "openrouter": "openai/gpt-4.1-mini",
    }
)


def saved_preset(row: Any) -> str:
    # SQLAlchemy column defaults are applied on INSERT, not object construction.
    preset = getattr(row, "voice_preset", None)
    return "custom" if preset is None else preset


def platform_configured(row: Any) -> bool:
    return saved_preset(row) in PLATFORM_MODELS and all(
        isinstance(value, str) and value.strip()
        for value in (
            getattr(row, "encrypted_platform_key", None),
            getattr(row, "platform_key_version", None),
        )
    )


def platform_verified(row: Any) -> bool:
    return platform_configured(row) and getattr(row, "platform_is_valid", False) is True
