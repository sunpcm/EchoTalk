"""首页推荐和复练共用的目录引用。"""

from pydantic import BaseModel

from schemas.scenario_goals import GoalDefinition


class CurriculumGoalBinding(BaseModel):
    """Explicit goal preview for one immutable material version."""

    material_id: str
    material_version: int
    goals: list[GoalDefinition]


class CurriculumRecommendation(BaseModel):
    """单条课程推荐。"""

    scenario_name: str
    difficulty_cefr: str
    category: str
    focus_skills: list[str]
    system_prompt_template: str
    goal_binding: CurriculumGoalBinding | None = None


class CurriculumPracticeResponse(BaseModel):
    """按目录顺序展示可自选的版本化专项。"""

    recommendations: list[CurriculumRecommendation]
