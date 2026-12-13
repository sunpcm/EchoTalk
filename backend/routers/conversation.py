"""对话路由：发送消息并获取 AI 回复。"""

import time

from fastapi import APIRouter, Depends, HTTPException
from openai import APIError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from auth import CurrentUser
from database import get_db
from dependencies import get_current_user
from models.session import Transcript, TranscriptRole
from schemas.conversation import ChatRequest, ChatResponse
from services.llm_service import SYSTEM_PROMPT, chat_completion
from services.session_admission import get_active_session_or_raise

router = APIRouter()


@router.post("/conversation/chat", response_model=ChatResponse)
async def send_message(
    body: ChatRequest,
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """读取历史后生成回复，确认会话仍可写再原子保存本轮对话。"""
    session_id = body.session_id
    user_id = current_user.id
    ended_detail = "会话已结束，无法发送消息"
    await get_active_session_or_raise(db, session_id, user_id, ended_detail)
    now_ms = int(time.time() * 1000)
    history = await db.execute(
        select(Transcript.role, Transcript.content)
        .where(Transcript.session_id == session_id)
        .order_by(Transcript.timestamp_ms, Transcript.id)
    )
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    messages.extend(
        {"role": role.value, "content": content} for role, content in history
    )
    messages.append({"role": "user", "content": body.message})

    # 此时未写转录。释放读事务和连接，慢调用期间允许取消、结束或删除。
    await db.commit()
    try:
        reply_text = await chat_completion(messages)
    except APIError:
        raise HTTPException(
            status_code=502,
            detail="LLM 服务调用失败: 请稍后重试",
        ) from None

    # 与取消、结束共用 Session 行锁。等锁后重读所有权和状态，丢弃迟到回复。
    session = await get_active_session_or_raise(
        db, session_id, user_id, ended_detail, for_update=True
    )
    session.startup_pending = False
    db.add(
        Transcript(
            session_id=session_id,
            role=TranscriptRole.user,
            content=body.message,
            timestamp_ms=now_ms,
        )
    )
    assistant_transcript = Transcript(
        session_id=session_id,
        role=TranscriptRole.assistant,
        content=reply_text,
        timestamp_ms=int(time.time() * 1000),
    )
    db.add(assistant_transcript)
    await db.flush()
    response = ChatResponse(
        reply=reply_text,
        transcript_id=assistant_transcript.id,
        audio_base64=None,
    )
    await db.commit()
    return response
