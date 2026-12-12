"""用户相关 ORM 模型：users 表、user_profiles 表与 user_settings 表。"""

import enum
import uuid
from datetime import datetime

from sqlalchemy import (
    ARRAY,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from models.base import Base
from time_utils import utc_now


class SubscriptionTier(str, enum.Enum):
    """用户订阅等级。"""

    free = "free"
    pro = "pro"
    premium = "premium"


class STTProvider(str, enum.Enum):
    """STT 服务提供商。"""

    deepgram = "deepgram"


class LLMProvider(str, enum.Enum):
    """LLM 服务提供商。"""

    siliconflow = "siliconflow"
    openrouter = "openrouter"


class TTSProvider(str, enum.Enum):
    """TTS 服务提供商。"""

    cartesia = "cartesia"


class User(Base):
    """用户主表。"""

    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("auth_issuer", "auth_subject", name="uq_users_auth_identity"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    password_hash: Mapped[str | None] = mapped_column(String(255), nullable=True)
    auth_issuer: Mapped[str | None] = mapped_column(String(500), nullable=True)
    auth_subject: Mapped[str | None] = mapped_column(String(500), nullable=True)
    subscription_tier: Mapped[SubscriptionTier] = mapped_column(
        Enum(SubscriptionTier, name="subscription_tier_enum"),
        default=SubscriptionTier.free,
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, nullable=False
    )

    # 关系
    profile: Mapped["UserProfile | None"] = relationship(
        back_populates="user", uselist=False, lazy="selectin"
    )
    sessions: Mapped[list["Session"]] = relationship(  # noqa: F821
        back_populates="user", lazy="selectin"
    )
    settings: Mapped["UserSettings | None"] = relationship(
        back_populates="user", uselist=False, lazy="selectin"
    )


class UserProfile(Base):
    """用户配置表（一对一）。"""

    __tablename__ = "user_profiles"

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id"), primary_key=True
    )
    native_language: Mapped[str | None] = mapped_column(
        String(10), nullable=True
    )  # e.g. 'zh-CN'
    target_level: Mapped[str | None] = mapped_column(
        String(20), nullable=True
    )  # e.g. 'B2', 'IELTS 7'
    learning_goals = mapped_column(
        ARRAY(Text), nullable=True
    )  # e.g. ['job_interview', 'daily_chat']
    total_practice_minutes: Mapped[int] = mapped_column(Integer, default=0)

    # 关系
    user: Mapped["User"] = relationship(back_populates="profile")


class UserSettings(Base):
    """用户服务配置表（一对一）。存储双轨制开关与加密后的自定义 API Key。"""

    __tablename__ = "user_settings"
    __table_args__ = (
        CheckConstraint("voice_revision >= 0", name="ck_user_settings_voice_revision"),
        CheckConstraint(
            "(voice_preset = 'custom' AND encrypted_platform_key IS NULL"
            " AND platform_key_version IS NULL AND NOT platform_is_valid)"
            " OR (voice_preset IN ('siliconflow', 'openrouter')"
            " AND encrypted_platform_key IS NOT NULL AND encrypted_platform_key <> ''"
            " AND platform_key_version IS NOT NULL AND platform_key_version <> '')",
            name="ck_user_settings_voice_preset",
        ),
        CheckConstraint(
            "theme IN ('warm', 'cool', 'dark')",
            name="ck_user_settings_theme",
        ),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id"), primary_key=True
    )
    is_custom_mode: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default="true", nullable=False
    )
    is_custom_verified: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )

    theme: Mapped[str] = mapped_column(
        String(20), nullable=False, default="warm", server_default="warm"
    )

    voice_revision: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    voice_preset: Mapped[str] = mapped_column(
        String(20), nullable=False, default="custom", server_default="custom"
    )
    encrypted_platform_key: Mapped[str | None] = mapped_column(Text)
    platform_key_version: Mapped[str | None] = mapped_column(String(100))
    platform_is_valid: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )

    # 提供商选择
    stt_provider: Mapped[STTProvider | None] = mapped_column(
        Enum(STTProvider, name="stt_provider_enum"), nullable=True
    )
    llm_provider: Mapped[LLMProvider | None] = mapped_column(
        Enum(LLMProvider, name="llm_provider_enum"), nullable=True
    )
    llm_model: Mapped[str | None] = mapped_column(String(100), nullable=True)
    tts_provider: Mapped[TTSProvider | None] = mapped_column(
        Enum(TTSProvider, name="tts_provider_enum"), nullable=True
    )

    # 加密后的 API Key（Fernet token）
    encrypted_stt_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    stt_key_version: Mapped[str | None] = mapped_column(String(100), nullable=True)
    stt_is_valid: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )
    encrypted_llm_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    llm_key_version: Mapped[str | None] = mapped_column(String(100), nullable=True)
    llm_is_valid: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )
    encrypted_tts_key: Mapped[str | None] = mapped_column(Text, nullable=True)
    tts_key_version: Mapped[str | None] = mapped_column(String(100), nullable=True)
    tts_is_valid: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )

    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utc_now, onupdate=utc_now, nullable=False
    )

    # 关系
    user: Mapped["User"] = relationship(back_populates="settings")
