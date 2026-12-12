"""会话准入服务：用户/密钥/套餐校验与活跃会话状态校验。"""

import uuid

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import lazyload, selectinload

from models.session import Session, SessionStatus
from models.user import SubscriptionTier, User
from voice_presets import platform_verified, saved_preset


async def verify_session_admission(db: AsyncSession, user_id: uuid.UUID) -> None:
    """校验用户存在、设置已配置、自备密钥已验证及套餐权限。"""
    user_stmt = (
        select(User)
        .where(User.id == user_id)
        .options(selectinload(User.settings))
        .execution_options(populate_existing=True)
    )
    user_obj = (await db.execute(user_stmt)).scalar_one_or_none()
    if not user_obj:
        raise HTTPException(status_code=401, detail="User not found.")
    settings_obj = user_obj.settings
    if not settings_obj:
        raise HTTPException(status_code=400, detail="请先在设置中完成模型与密钥配置。")
    if settings_obj.is_custom_mode:
        if not settings_obj.is_custom_verified or (
            saved_preset(settings_obj) != "custom"
            and not platform_verified(settings_obj)
        ):
            raise HTTPException(
                status_code=400,
                detail="自备密钥未验证或验证失败，请先完成密钥验证。",
            )
    else:
        if user_obj.subscription_tier == SubscriptionTier.free:
            raise HTTPException(
                status_code=403, detail="高级服务器线路仅限 VIP 用户使用。"
            )


async def get_owned_session_or_raise(
    db: AsyncSession,
    session_id: uuid.UUID,
    user_id: uuid.UUID,
    *,
    for_update: bool = False,
    load_details: bool = True,
) -> Session:
    stmt = select(Session).where(Session.id == session_id, Session.user_id == user_id)
    if not load_details:
        # 仅做准入校验时不在行锁内重读完整历史、文档与分析任务。
        stmt = stmt.options(lazyload("*"))
    if for_update:
        # User.sessions 可在等锁前预载，必须用获得锁后的行和转录刷新身份映射。
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    session = (await db.execute(stmt)).scalar_one_or_none()
    if session is None:
        raise HTTPException(status_code=404, detail="会话不存在")
    return session


async def get_active_session_or_raise(
    db: AsyncSession,
    session_id: uuid.UUID,
    user_id: uuid.UUID,
    ended_detail: str,
    *,
    for_update: bool = False,
) -> Session:
    session = await get_owned_session_or_raise(
        db, session_id, user_id, for_update=for_update, load_details=False
    )
    if session.status != SessionStatus.active:
        raise HTTPException(status_code=400, detail=ended_detail)
    return session
