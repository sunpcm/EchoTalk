"""发音评估与知识追踪路由。"""

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from auth import CurrentUser
from database import get_db
from dependencies import get_current_user
from models.exercise import GrammarError, PronunciationAssessment
from models.goal_evaluation import (
    GoalEvaluationResult,
    GoalResult,
    GoalRun,
    GoalRunStatus,
)
from models.knowledge import KnowledgeState, Skill
from models.learning_event import LearningEvent
from models.session import Session, SessionStatus
from schemas.assessment import (
    AssessmentResponse,
    GrammarErrorResponse,
    KnowledgeStateResponse,
    PracticeProgressResponse,
    SkillResponse,
    WeeklyGrammarSummary,
)
from services.curriculum_recommendations import practice_for
from services.practice_goals import PRACTICE_SKILLS
from services.weekly_grammar_queries import query_weekly_grammar

router = APIRouter()


# ─── 知识追踪端点（必须在 /{session_id} 之前，避免路径冲突） ───


@router.get(
    "/assessments/knowledge/states",
    response_model=list[KnowledgeStateResponse | PracticeProgressResponse],
)
async def get_knowledge_states(
    include_practice: bool = False,
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """查询本人知识状态。显式选择后，另含只有专项成功记录的技能。"""
    user_id = current_user.id
    # Separate successful target use from grammar observations. No zero-error
    # inference and no mutation of the versioned BKT ledger on reads.
    errors = (
        select(LearningEvent.skill_id, func.count().label("n"))
        .where(
            LearningEvent.user_id == user_id,
            LearningEvent.event_type == "grammar_observation",
            LearningEvent.is_synthetic.is_(False),
        )
        .group_by(LearningEvent.skill_id)
        .subquery()
    )
    target_skill = case(PRACTICE_SKILLS, value=GoalEvaluationResult.goal_id)
    successes = (
        select(
            target_skill.label("skill_id"),
            func.count(func.distinct(Session.id)).label("n"),
        )
        .select_from(Session)
        .join(GoalRun, GoalRun.session_id == Session.id)
        .join(GoalEvaluationResult, GoalEvaluationResult.run_id == GoalRun.id)
        .where(
            Session.user_id == user_id,
            Session.status == SessionStatus.completed,
            GoalRun.status == GoalRunStatus.succeeded,
            GoalEvaluationResult.goal_id.in_(PRACTICE_SKILLS),
            GoalEvaluationResult.goal_version == 1,
            GoalEvaluationResult.result == GoalResult.achieved,
        )
        .group_by(target_skill)
        .subquery()
    )
    stmt = (
        select(KnowledgeState, Skill, errors.c.n, successes.c.n)
        .select_from(Skill)
        .outerjoin(
            KnowledgeState,
            and_(
                KnowledgeState.skill_id == Skill.id, KnowledgeState.user_id == user_id
            ),
        )
        .outerjoin(errors, errors.c.skill_id == Skill.id)
        .outerjoin(successes, successes.c.skill_id == Skill.id)
        .where(
            or_(
                KnowledgeState.id.is_not(None),
                successes.c.n.is_not(None) if include_practice else False,
            )
        )
        .order_by(Skill.category, Skill.id)
    )
    result = await db.execute(stmt)
    rows = result.all()

    return [
        PracticeProgressResponse(
            skill_id=skill.id,
            skill_name=skill.name,
            skill_category=skill.category,
            correction_count=corrections or 0,
            practice_successes=completed,
        )
        if state is None
        else KnowledgeStateResponse(
            id=state.id,
            user_id=state.user_id,
            skill_id=state.skill_id,
            skill_name=skill.name,
            skill_category=skill.category,
            p_mastery=state.p_mastery,
            updated_at=state.updated_at,
            correction_count=(corrections or 0)
            if skill.category == "grammar"
            else None,
            practice_successes=(completed or 0)
            if skill.category == "grammar"
            else None,
        )
        for state, skill, corrections, completed in rows
    ]


@router.get(
    "/assessments/knowledge/skills",
    response_model=list[SkillResponse],
)
async def list_skills(
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """查询所有技能定义。"""
    stmt = select(Skill).order_by(Skill.category, Skill.id)
    result = await db.execute(stmt)
    skills = result.scalars().all()
    return skills


# ─── 七天语法统计端点（必须在 /{session_id} 之前，避免路径冲突） ───


@router.get(
    "/assessments/weekly-grammar",
    response_model=WeeklyGrammarSummary,
)
async def get_weekly_grammar(
    end_date: str = Query(..., pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"),
    timezone: str = Query(..., min_length=1, max_length=128),
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """返回截至 end_date 的七个本地自然日真实语法错误稳定 Top 3 聚合。"""
    return await query_weekly_grammar(
        db,
        user_id=current_user.id,
        end_date=end_date,
        timezone_name=timezone,
    )


# ─── 发音评估端点 ───


@router.get(
    "/assessments/{session_id}",
    response_model=AssessmentResponse,
)
async def get_assessment(
    session_id: uuid.UUID,
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """查询发音评估结果。"""
    # 验证会话归属
    session = await _verify_session_owner(session_id, current_user, db)
    if session is None:
        raise HTTPException(status_code=404, detail="会话不存在")

    stmt = select(PronunciationAssessment).where(
        PronunciationAssessment.session_id == session_id
    )
    result = await db.execute(stmt)
    assessment = result.scalar_one_or_none()

    if assessment is None:
        raise HTTPException(status_code=404, detail="评估结果不存在")

    return assessment


@router.get(
    "/assessments/{session_id}/grammar",
    response_model=list[GrammarErrorResponse],
)
async def get_grammar_errors(
    session_id: uuid.UUID,
    current_user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """查询语法错误列表。"""
    session = await _verify_session_owner(session_id, current_user, db)
    if session is None:
        raise HTTPException(status_code=404, detail="会话不存在")

    stmt = (
        select(GrammarError)
        .where(GrammarError.session_id == session_id)
        .order_by(GrammarError.created_at)
    )
    result = await db.execute(stmt)
    errors = result.scalars().all()
    response = []
    for error in errors:
        item = GrammarErrorResponse.model_validate(error)
        if not item.is_synthetic and item.source == "sgec":
            item.practice = practice_for(item.skill_tag)
        response.append(item)
    return response


# ─── 工具函数 ───


async def _verify_session_owner(
    session_id: uuid.UUID,
    current_user: CurrentUser,
    db: AsyncSession,
) -> Session | None:
    """验证会话存在且属于当前用户。"""
    stmt = select(Session).where(
        Session.id == session_id,
        Session.user_id == current_user.id,
    )
    result = await db.execute(stmt)
    return result.scalar_one_or_none()
