import type { CurriculumGoalBinding, CurriculumRecommendation } from "@/lib/api/assessments";

export type PracticeLesson = CurriculumRecommendation & {
  readonly goal_binding: CurriculumGoalBinding;
};

// The picker must never silently downgrade a malformed catalog row to an unbound call.
export function practiceLessons(rows: readonly CurriculumRecommendation[]): PracticeLesson[] {
  const ids = new Set<string>();
  return rows.map((row) => {
    const binding = row.goal_binding;
    if (
      !row.scenario_name.trim() ||
      !Array.isArray(row.focus_skills) ||
      row.focus_skills.length !== 1 ||
      !row.focus_skills[0].trim() ||
      !row.difficulty_cefr.trim() ||
      !binding?.material_id.trim() ||
      ids.has(binding.material_id) ||
      !Number.isSafeInteger(binding.material_version) ||
      binding.material_version <= 0 ||
      !Array.isArray(binding.goals) ||
      !binding.goals.length ||
      !binding.goals.every(
        (goal) =>
          goal.goal_id.startsWith(binding.material_id + ":") &&
          Number.isSafeInteger(goal.goal_version) &&
          goal.goal_version > 0 &&
          goal.description_zh.trim(),
      )
    ) {
      throw new Error("Invalid practice lesson");
    }
    ids.add(binding.material_id);
    return { ...row, goal_binding: binding };
  });
}

export function otherLevel(rows: PracticeLesson[], current: PracticeLesson) {
  return rows.find(
    (row) =>
      row.focus_skills[0] === current.focus_skills[0] &&
      row.difficulty_cefr !== current.difficulty_cefr &&
      row.scenario_name !== current.scenario_name &&
      row.goal_binding.material_id !== current.goal_binding.material_id,
  );
}

export function initialLesson(
  rows: PracticeLesson[],
  recommendations: readonly CurriculumRecommendation[],
  nextSkill?: string,
) {
  const choices = nextSkill ? rows.filter((row) => row.focus_skills[0] === nextSkill) : rows;
  for (const card of recommendations) {
    const match = choices.find(
      (row) =>
        row.goal_binding.material_id === card.goal_binding?.material_id &&
        row.goal_binding.material_version === card.goal_binding.material_version,
    );
    if (match) return nextSkill ? (otherLevel(choices, match) ?? match) : match;
  }
  return choices[0];
}
