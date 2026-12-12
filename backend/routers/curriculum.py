"""自适应课程推荐路由：基于 BKT 弱项和离线语料目录生成练习场景。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from auth import CurrentUser
from database import get_db
from dependencies import get_current_user
from models.knowledge import KnowledgeState, Skill
from schemas.curriculum import CurriculumPracticeResponse, CurriculumRecommendation
from services.curriculum_recommendations import practice_recommendations, recommendation
from services.knowledge.bkt_model import MASTERY_THRESHOLD
from services.material_catalog import get_material_catalog
from services.rag_service import retrieve_materials

router = APIRouter()


# ─── 响应模型 ──────────────────────────────────────────────────


class CurriculumNextResponse(BaseModel):
    """GET /api/curriculum/next 响应体。"""

    weakest_skill: str
    weakest_skill_mastery: float
    target_level: str
    recommendations: list[CurriculumRecommendation]


# ─── 端点 ──────────────────────────────────────────────────────


@router.get("/curriculum/practice", response_model=CurriculumPracticeResponse)
async def get_practice_curriculum(
    _current_user: CurrentUser = Depends(get_current_user),
) -> CurriculumPracticeResponse:
    """登录后可直接选课，不读取或更新个人知识状态。"""
    return CurriculumPracticeResponse(recommendations=practice_recommendations())


@router.get(
    "/curriculum/next",
    response_model=CurriculumNextResponse,
    response_model_exclude_none=True,
)
async def get_next_curriculum(
    include_goals: Annotated[bool, Query()] = False,
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    获取下一步推荐练习场景。

    逻辑:
    1. 读取当前用户的 knowledge_states，找到 p_mastery < 0.95 的最弱技能
    2. 调用 RAG 服务，检索与弱技能相关的教学语料
    3. 为每条语料构建 system_prompt_template，返回推荐列表
    """
    user_id = current_user.id

    # ── 1. 查询用户知识状态 ──────────────────────────────────
    stmt = (
        select(KnowledgeState, Skill)
        .join(Skill, KnowledgeState.skill_id == Skill.id)
        .where(KnowledgeState.user_id == user_id)
        .order_by(KnowledgeState.p_mastery.asc(), Skill.id)
    )
    result = await db.execute(stmt)
    rows = result.all()

    # 收集未掌握的技能（p_mastery < threshold）
    weak_entries = [
        (state, skill) for state, skill in rows if state.p_mastery < MASTERY_THRESHOLD
    ]

    # 若无知识状态记录或全部已掌握，使用默认推荐
    if not weak_entries:
        weakest_skill_id = "verb_tense_past"
        weakest_mastery = 0.1
        # Preserve the cold-start order. The legacy fallback label is not evidence.
        weak_skill_ids = []
    else:
        weakest_state, _ = weak_entries[0]
        weakest_skill_id = weakest_state.skill_id
        weakest_mastery = weakest_state.p_mastery
        # 取最弱的 3 个技能作为检索 query
        weak_skill_ids = [s.skill_id for s, _ in weak_entries[:3]]

    # ── 2. 确定目标 CEFR 等级 ───────────────────────────────
    # 简化逻辑：根据最弱技能掌握度推断当前水平
    if weakest_mastery < 0.3:
        target_level = "A2"
    elif weakest_mastery < 0.6:
        target_level = "B1"
    else:
        target_level = "B2"

    # ── 3. 确定性离线检索 ────────────────────────────────────
    materials = retrieve_materials(
        weak_skills=weak_skill_ids,
        target_level=target_level,
        top_k=3,
        preferred_skill=weakest_skill_id if weak_entries and include_goals else None,
        include_practice=include_goals,
    )
    catalog_by_id = (
        {material.id: material for material in get_material_catalog()}
        if include_goals
        else {}
    )

    # ── 4. 构建推荐列表 ─────────────────────────────────────
    recommendations = [
        recommendation(mat, goals=catalog_by_id.get(mat.id)) for mat in materials
    ]

    return CurriculumNextResponse(
        weakest_skill=weakest_skill_id,
        weakest_skill_mastery=round(weakest_mastery, 4),
        target_level=target_level,
        recommendations=recommendations,
    )
