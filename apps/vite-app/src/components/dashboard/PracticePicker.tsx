import { useEffect, useId, useState, type ReactNode } from "react";
import { initialLesson, otherLevel, practiceLessons, type PracticeLesson } from "@/data/practice";
import { lessonsZh as t } from "@/i18n/lessons-zh";
import { resolveSkillLabel } from "@/i18n/skillLabels";
import { zhCN } from "@/i18n/zh-CN";
import { getPracticeCurriculum, type CurriculumRecommendation } from "@/lib/api/assessments";
import { useAssessmentStore } from "@/store/assessment";
import { formatTitle } from "@/utils/format";

interface PickerProps {
  recommendations: readonly CurriculumRecommendation[];
  disabled: boolean;
  children: (lesson: PracticeLesson) => ReactNode;
}

const action =
  "text-accent focus-visible:ring-accent min-h-[44px] rounded-sm px-2 font-medium focus-visible:ring-2 disabled:opacity-60";

export function PracticePicker(props: PickerProps) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice>({});
  const states = useAssessmentStore((state) => state.knowledgeStates);
  const successes = states.filter(
    (state) => state.skill_category === "grammar" && (state.practice_successes ?? 0) > 0,
  );

  return (
    <section aria-label={t.title} className="border-border-soft mt-6 min-w-0 border-t pt-4">
      <div className="flex flex-wrap items-center gap-x-3">
        <button
          type="button"
          className={action}
          aria-expanded={open}
          aria-controls={panelId}
          disabled={props.disabled}
          onClick={() => {
            setChoice({});
            setOpen(!open);
          }}
        >
          {t.title} <span aria-hidden="true">{open ? "−" : "+"}</span>
        </button>
        <span className="text-text-muted text-sm">{t.hint}</span>
      </div>
      {successes.map((state) => (
        <div key={state.skill_id} className="flex flex-wrap items-center gap-x-3 text-sm">
          <span className="text-success-text">
            {t.success(
              resolveSkillLabel(state.skill_id, formatTitle),
              state.practice_successes ?? 0,
            )}
          </span>
          <button
            type="button"
            className={action}
            aria-controls={panelId}
            disabled={props.disabled}
            onClick={() => {
              setChoice({ nextSkill: state.skill_id, lesson: choice.lesson });
              setOpen(true);
            }}
          >
            {t.next} · {resolveSkillLabel(state.skill_id, formatTitle)}
          </button>
        </div>
      ))}
      <div id={panelId} hidden={!open}>
        {open && <PracticeOptions {...props} choice={choice} onChange={setChoice} />}
      </div>
    </section>
  );
}

type Choice = { nextSkill?: string; lesson?: PracticeLesson };

function PracticeOptions({
  choice,
  onChange,
  disabled,
  recommendations: initialCards,
  children,
}: PickerProps & { choice: Choice; onChange: (choice: Choice) => void }) {
  // A recommendation response arriving after the picker opens must not switch lessons.
  const [recommendations] = useState(initialCards);
  const [lessons, setLessons] = useState<PracticeLesson[]>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getPracticeCurriculum({ signal })
      .then(({ recommendations }) => {
        if (!signal.aborted) setLessons(practiceLessons(recommendations));
      })
      .catch(() => {
        if (!signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [attempt]);

  if (error) {
    return (
      <div role="alert" className="text-text-muted text-sm">
        {t.error}
        <button
          type="button"
          className={action}
          disabled={disabled}
          onClick={() => {
            setError(false);
            setAttempt(attempt + 1);
          }}
        >
          {zhCN.dashboard.retry}
        </button>
      </div>
    );
  }
  if (!lessons) return <p role="status">{t.loading}</p>;
  if (!lessons.length) return <p role="status">{t.empty}</p>;

  // A success count spans both levels. Only the actual card or selection identifies a lesson.
  const selected = choice.nextSkill
    ? initialLesson(
        lessons,
        choice.lesson ? [choice.lesson, ...recommendations] : recommendations,
        choice.nextSkill,
      )
    : (choice.lesson ?? initialLesson(lessons, recommendations));
  const skills = [...new Set(lessons.map((row) => row.focus_skills[0]))];
  const variants = lessons.filter((row) => row.focus_skills[0] === selected?.focus_skills[0]);
  const alternate = selected && otherLevel(variants, selected);

  return (
    <>
      <div className="mb-4 grid min-w-0 items-end gap-x-4 sm:grid-cols-2">
        <label className="journal-speaking-difficulty">
          {t.skill}
          <select
            disabled={disabled}
            value={selected?.focus_skills[0] ?? ""}
            onChange={(event) => {
              const skill = event.currentTarget.value;
              onChange({ lesson: lessons.find((row) => row.focus_skills[0] === skill) });
            }}
          >
            {!selected && (
              <option value="" disabled>
                {t.skill}
              </option>
            )}
            {skills.map((skill) => (
              <option key={skill} value={skill}>
                {resolveSkillLabel(skill, formatTitle)}
              </option>
            ))}
          </select>
        </label>
        {selected && (
          <label className="journal-speaking-difficulty">
            {t.level}
            <select
              value={selected.goal_binding.material_id}
              disabled={disabled}
              onChange={(event) => {
                const id = event.currentTarget.value;
                onChange({ lesson: variants.find((row) => row.goal_binding.material_id === id) });
              }}
            >
              {variants.map(({ difficulty_cefr: level, goal_binding: binding }) => (
                <option key={binding.material_id} value={binding.material_id}>
                  {level === "A2" ? t.basic : level === "B2" ? t.advanced : level}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {alternate && (
        <button
          type="button"
          className={action}
          disabled={disabled}
          onClick={() => onChange({ lesson: alternate })}
        >
          {t.another} · {alternate.difficulty_cefr}
        </button>
      )}
      <div aria-live="polite" className="min-w-0 [overflow-wrap:anywhere]">
        {selected ? children(selected) : <p>{t.unavailable}</p>}
      </div>
    </>
  );
}
