import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { SkillTree } from "./SkillTree";
import type { KnowledgeStateResponse } from "@/lib/api";

describe("SkillTree accessibility", () => {
  it("renders nothing for an empty skill list", () => {
    const { container } = render(<SkillTree states={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("reserves accessible mastery bars for pronunciation and handles older grammar data", () => {
    const states: KnowledgeStateResponse[] = [
      {
        id: "ks-1",
        user_id: "u1",
        skill_id: "pron_1",
        skill_name: "元音 /æ/ 发音",
        skill_category: "pronunciation",
        p_mastery: 0.82,
        updated_at: "2025-01-01T00:00:00Z",
      },
      {
        id: "ks-2",
        user_id: "u1",
        skill_id: "gram_1",
        skill_name: "现在完成时",
        skill_category: "grammar",
        p_mastery: 0.96,
        updated_at: "2025-01-01T00:00:00Z",
      },
    ];

    render(<SkillTree states={states} />);

    const progressbars = screen.getAllByRole("progressbar");
    expect(progressbars).toHaveLength(1);

    expect(progressbars[0]).toHaveAttribute("aria-valuenow", "82");
    expect(progressbars[0]).toHaveAttribute("aria-valuemin", "0");
    expect(progressbars[0]).toHaveAttribute("aria-valuemax", "100");
    expect(progressbars[0]).toHaveAttribute("aria-valuetext", "82%");
    expect(progressbars[0]).toHaveAttribute("aria-label", "元音 /æ/ 发音");

    expect(screen.getByText("现在完成时")).toBeInTheDocument();
    expect(screen.getByText("暂无复练记录")).toBeInTheDocument();
    expect(screen.queryByText("96%")).not.toBeInTheDocument();
  });

  it("shows positive evidence before the first correction, without invented mastery", () => {
    render(
      <SkillTree
        states={[
          {
            skill_id: "verb_tense_past",
            skill_name: "Simple past",
            skill_category: "grammar",
            correction_count: 0,
            practice_successes: 1,
          },
        ]}
      />,
    );
    expect(screen.getByText("过去时态")).toBeInTheDocument();
    expect(screen.getByText("累计 0 条纠错")).toBeInTheDocument();
    expect(screen.getByText("已在 1 次复练中用对")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("shows separately observed correct use instead of rounding two errors to 0%", () => {
    const state: KnowledgeStateResponse = {
      id: "ks-3",
      user_id: "u1",
      skill_id: "verb_tense_past",
      skill_name: "Simple past",
      skill_category: "grammar",
      p_mastery: 0.0017331,
      correction_count: 2,
      practice_successes: 0,
      updated_at: "2026-12-12T00:00:00Z",
    };
    const { rerender } = render(<SkillTree states={[state]} />);
    expect(screen.getByText("过去时态")).toBeInTheDocument();
    expect(screen.getByText("累计 2 条纠错")).toBeInTheDocument();
    expect(screen.getByText("建议复练")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
    rerender(<SkillTree states={[{ ...state, practice_successes: 1 }]} />);
    expect(screen.getByText("已在 1 次复练中用对")).toBeInTheDocument();
    expect(screen.queryByText("建议复练")).not.toBeInTheDocument();
  });
});
