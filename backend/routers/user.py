"""用户设置与本人数据导出路由。"""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import lazyload

from auth import AuthIdentity, CurrentUser
from database import get_db
from dependencies import (
    get_authenticated_identity,
    get_current_user,
    get_current_user_from_identity,
)
from models.user import (
    User,
    UserSettings,
)
from schemas.user import (
    SettingsConflictResponse,
    SettingsValidationResponse,
    UserSettingsResponse,
    UserSettingsUpdate,
)
from schemas.user_account_deletion import UserAccountDeletionResponse
from schemas.user_data_export import (
    UserDataExport,
    UserDataExportV2,
    UserDataExportV3,
)
from services.learning_event_cutover import lock_cutover_control_for_update
from services.learning_event_lifecycle import (
    acquire_exclusive_lifecycle_barrier,
)
from services.user_account_deletion import (
    delete_user_account as delete_user_account_data,
)
from services.user_data_export import (
    build_user_data_export,
    get_user_data_export_session_factory,
    serialize_user_data_export,
)
from services.user_settings_service import (
    UserSettingsService,
)
from services.validation_service import (
    ProviderValidationResult,
    ProviderValidationService,
)
from utils.crypto import decrypt_api_key, encrypt_api_key


class _SettingsWriteRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def settings_handler(request: Request):
            try:
                return await handler(request)
            except RequestValidationError:
                # Pydantic errors may include the entire raw body, even for bad JSON.
                raise HTTPException(
                    status_code=422, detail="Invalid settings."
                ) from None

        return settings_handler


router = APIRouter()
_settings_write = APIRouter(route_class=_SettingsWriteRoute)
logger = logging.getLogger(__name__)
USER_ACCOUNT_DELETION_ERROR = "Unable to delete user account."
USER_DATA_EXPORT_ERROR = "Unable to export user data."


async def _lock_account_deletion_control(
    db: AsyncSession = Depends(get_db),
) -> None:
    """Serialize with event writers before mapping or locking the local user."""
    await acquire_exclusive_lifecycle_barrier(db)
    await lock_cutover_control_for_update(db)


async def _get_account_deletion_user(
    _identity: AuthIdentity = Depends(get_authenticated_identity),
    _control_lock: None = Depends(_lock_account_deletion_control),
    current_user: CurrentUser = Depends(get_current_user_from_identity),
) -> CurrentUser:
    """Reject unauthenticated requests before waiting for the deletion gate."""
    return current_user


def get_key_status(has_key: bool, is_valid: bool | None) -> str:
    """薄兼容委托：获取密钥状态。"""
    return UserSettingsService.get_key_status(has_key, is_valid)


def _decrypt_and_rotate(row: UserSettings, prefix: str) -> str | None:
    """薄兼容委托：读取某个凭据；旧版本被使用时立即改写为 active key。"""
    return UserSettingsService.decrypt_and_rotate(
        row,
        prefix,
        decrypt_fn=decrypt_api_key,
        encrypt_fn=encrypt_api_key,
    )


def _as_validation_result(
    result: ProviderValidationResult | bool,
) -> ProviderValidationResult:
    """薄兼容委托：兼容测试替身，生产实现始终返回分类结果。"""
    return UserSettingsService.as_validation_result(result)


def _build_user_settings_response(
    row: UserSettings | None, tier: str
) -> UserSettingsResponse:
    """薄兼容委托：从数据库 UserSettings 对象与订阅等级构建 UserSettingsResponse 响应结构。"""
    return UserSettingsService.build_user_settings_response(row, tier)


def _validate_custom_mode_permission(
    user_obj: User | None, is_custom_mode: bool | None
) -> None:
    """薄兼容委托：鉴权：只有非 free 用户才能关闭 is_custom_mode。"""
    UserSettingsService.validate_custom_mode_permission(user_obj, is_custom_mode)


async def _validate_provider_keys(
    row: UserSettings, body: UserSettingsUpdate
) -> tuple[bool, bool, bool]:
    """薄兼容委托：校验各种 provider key 是否有效。如有不合法 key 抛出 422 异常。"""
    return await UserSettingsService.validate_provider_keys(
        row,
        body,
        decrypt_fn=decrypt_api_key,
        encrypt_fn=encrypt_api_key,
        validation_service=ProviderValidationService,
    )


def _apply_settings_update(
    row: UserSettings,
    body: UserSettingsUpdate,
    stt_valid: bool,
    llm_valid: bool,
    tts_valid: bool,
) -> None:
    """薄兼容委托：按请求更新 UserSettings 行属性并加密存放 API key。"""
    UserSettingsService.apply_settings_update(
        row,
        body,
        stt_valid,
        llm_valid,
        tts_valid,
        encrypt_fn=encrypt_api_key,
    )


@router.get(
    "/user/data-export",
    response_model=UserDataExport | UserDataExportV2 | UserDataExportV3,
)
async def export_user_data(
    current_user: CurrentUser = Depends(get_current_user),
    session_factory: async_sessionmaker[AsyncSession] = Depends(
        get_user_data_export_session_factory
    ),
    schema_version: Annotated[int, Query(ge=1, le=3)] = 1,
) -> Response:
    """Export the authenticated user's data as one complete JSON attachment."""
    try:
        if schema_version == 1:
            export = await build_user_data_export(
                session_factory=session_factory,
                user_id=current_user.id,
            )
        elif schema_version == 2:
            export = await build_user_data_export(
                session_factory=session_factory,
                user_id=current_user.id,
                include_session_goals=True,
            )
        else:
            export = await build_user_data_export(
                session_factory=session_factory,
                user_id=current_user.id,
                include_session_goals=True,
                include_goal_evaluations=True,
            )
        payload = serialize_user_data_export(export)
    except Exception as exc:
        logger.error(
            "User data export failed with %s",
            type(exc).__name__,
        )
        return JSONResponse(
            status_code=500,
            content={"detail": USER_DATA_EXPORT_ERROR},
        )

    return Response(
        content=payload,
        media_type="application/json",
        headers={
            "Cache-Control": "no-store",
            "Content-Disposition": (
                'attachment; filename="echotalk-user-data-export.json"'
            ),
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.delete("/user/account", response_model=UserAccountDeletionResponse)
async def delete_current_user_account(
    current_user: CurrentUser = Depends(_get_account_deletion_user),
    db: AsyncSession = Depends(get_db),
) -> UserAccountDeletionResponse | JSONResponse:
    """Permanently delete the authenticated account and all owned local data."""
    try:
        await delete_user_account_data(db=db, user_id=current_user.id)
        await db.commit()
    except Exception as exc:
        try:
            await db.rollback()
        except Exception as rollback_exc:
            logger.error(
                "User account deletion rollback failed with %s",
                type(rollback_exc).__name__,
            )
        logger.error(
            "User account deletion failed with %s",
            type(exc).__name__,
        )
        return JSONResponse(
            status_code=500,
            content={"detail": USER_ACCOUNT_DELETION_ERROR},
        )

    return UserAccountDeletionResponse(status="deleted")


@router.get("/user/settings", response_model=UserSettingsResponse)
async def get_user_settings(
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """获取当前用户的双轨制配置。密钥字段仅返回是否存在，不返回明文。"""
    user_id = current_user.id
    user_stmt = select(User).where(User.id == user_id)
    user_result = await db.execute(user_stmt)
    user_obj = user_result.scalar_one_or_none()

    tier = user_obj.subscription_tier.value if user_obj else "free"

    stmt = select(UserSettings).where(UserSettings.user_id == user_id)
    result = await db.execute(stmt)
    row = result.scalar_one_or_none()

    return UserSettingsService.build_user_settings_response(row, tier)


@_settings_write.put(
    "/user/settings",
    response_model=UserSettingsResponse,
    responses={
        409: {
            "model": SettingsConflictResponse,
            "description": "Voice settings changed. Reload before saving.",
        },
        422: {
            "model": SettingsValidationResponse,
            "description": "Settings rejected. Raw input is omitted.",
        },
    },
)
async def update_user_settings(
    body: UserSettingsUpdate,
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """更新当前用户的双轨制配置。支持部分更新，密钥加密后入库。"""
    user_id = current_user.id

    # Lock the owner even on the first save (there may be no settings row yet).
    # Authentication may already have loaded both objects into the identity map.
    user_stmt = (
        select(User)
        .where(User.id == user_id)
        .options(lazyload("*"))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    user_result = await db.execute(user_stmt)
    user_obj = user_result.scalar_one_or_none()
    if user_obj is None:
        raise HTTPException(status_code=401, detail="User not found.")
    tier = user_obj.subscription_tier.value

    stmt = (
        select(UserSettings)
        .where(UserSettings.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    result = await db.execute(stmt)
    row = result.scalar_one_or_none()

    creating = row is None
    if row is None:
        row = UserSettings(user_id=user_id)

    UserSettingsService.check_voice_revision(row, body)
    UserSettingsService.validate_custom_mode_permission(user_obj, body.is_custom_mode)
    stt_valid, llm_valid, tts_valid = await UserSettingsService.validate_provider_keys(
        row,
        body,
        decrypt_fn=decrypt_api_key,
        encrypt_fn=encrypt_api_key,
        validation_service=ProviderValidationService,
    )

    UserSettingsService.apply_settings_update(
        row,
        body,
        stt_valid,
        llm_valid,
        tts_valid,
        encrypt_fn=encrypt_api_key,
    )

    if creating:
        db.add(row)
    await db.flush()
    await db.refresh(row)

    return UserSettingsService.build_user_settings_response(row, tier)


router.include_router(_settings_write)
