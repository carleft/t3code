import type { WorkflowStep } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { inferUpcomingWorkflowSteps, workflowStepTitle } from "./workflowUpcomingSteps";

const step = (input: Partial<WorkflowStep> & { readonly name: string }): WorkflowStep => ({
  kind: "step",
  status: "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  endedAt: "2026-01-01T00:01:00.000Z",
  ...input,
});

const open = { endedAt: null, workflow: "commander", status: "running" as const };

describe("inferUpcomingWorkflowSteps", () => {
  it("reads implement and review out of a plan result", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [
          step({
            name: "plan",
            result: {
              coderAssignments: ["coder"],
              selectedReviewerIds: ["reviewer"],
            },
          }),
        ],
      }).map((entry) => entry.name),
    ).toEqual(["implement", "review"]);
  });

  it("reads the pipeline out of a commander result, including one step per coder", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [
          step({
            name: "commander-dispatch",
            result: {
              selectedPlannerIds: ["planner"],
              coderAssignments: [{ agentId: "alpha" }],
              selectedReviewerIds: ["reviewer"],
            },
          }),
        ],
      }).map((entry) => entry.name),
    ).toEqual(["plan", "approve-plan", "implement", "review"]);
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [
          step({
            name: "commander-dispatch",
            result: {
              directPlan: "ship the fix",
              coderAssignments: [{ agentId: "alpha" }, { agentId: "beta" }],
              selectedReviewerIds: ["reviewer"],
            },
          }),
        ],
      }).map((entry) => entry.name),
    ).toEqual(["implement-1-alpha", "implement-2-beta", "review"]);
  });

  it("infers the next stage from step names", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [step({ name: "commander-route" })],
      }).map((entry) => entry.name),
    ).toEqual(["plan", "implement", "review"]);
    expect(
      inferUpcomingWorkflowSteps({
        run: { ...open, workflow: "custom" },
        questions: [],
        steps: [step({ name: "approve-plan" })],
      }).map((entry) => entry.name),
    ).toEqual(["implement", "review"]);
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [step({ name: "implement", status: "running", endedAt: null })],
      }).map((entry) => entry.name),
    ).toEqual(["review"]);
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [step({ name: "fix-tests" })],
      }).map((entry) => entry.name),
    ).toEqual(["review"]);
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [step({ name: "review" }), step({ name: "fix-tests" })],
      }).map((entry) => entry.name),
    ).toEqual(["review"]);
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [
          step({
            name: "plan",
            result: { nextSteps: ["review", "review", "implement"] },
          }),
        ],
      }).map((entry) => entry.name),
    ).toEqual(["review", "implement"]);
  });

  it("does not repeat implement or review once a suffixed step reached them", () => {
    const steps = [
      step({ name: "implement-1-deepseek" }),
      step({
        name: "review-review-composer-1",
        result: { selectedReviewerIds: ["reviewer"] },
      }),
    ];
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps,
      }),
    ).toEqual([{ key: "future:next", name: "", generic: true }]);
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [step({ name: "commander-triage-hydrogen" }), ...steps],
      }),
    ).toEqual([{ key: "future:next", name: "", generic: true }]);
  });

  it("shows coding and review while an approval is open and no triage step ran", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: { ...open, workflow: "plan-code-review-grok-codex" },
        questions: [{ name: "approve-plan-0" }],
        steps: [],
      }).map((entry) => entry.name),
    ).toEqual(["implement", "review"]);
  });

  it("treats plan approval as covering the plan phase", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: { ...open, workflow: "custom" },
        questions: [],
        steps: [step({ name: "commander-triage-hydrogen" }), step({ name: "approve-plan-0" })],
      }).map((entry) => entry.name),
    ).toEqual(["implement", "review"]);
  });

  it("keeps parallel coders apart", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [
          step({
            name: "commander-dispatch",
            result: {
              coderAssignments: [{ agentId: "alpha" }, { agentId: "beta" }],
              selectedReviewerIds: ["reviewer"],
            },
          }),
          step({ name: "implement-1-alpha" }),
        ],
      }).map((entry) => entry.name),
    ).toEqual(["implement-2-beta", "review"]);
  });

  it("expects another review after a fix even when a review already ran", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: open,
        questions: [],
        steps: [step({ name: "review-review-composer-1" }), step({ name: "fix-1" })],
      }).map((entry) => entry.name),
    ).toEqual(["review"]);
  });

  it("returns nothing once the run has ended", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: { endedAt: "t1", workflow: "commander", status: "completed" },
        questions: [],
        steps: [step({ name: "commander-route" })],
      }),
    ).toEqual([]);
  });

  it("uses a generic placeholder when the next step has no name", () => {
    expect(
      inferUpcomingWorkflowSteps({
        run: { endedAt: null, workflow: "custom", status: "running" },
        questions: [],
        steps: [step({ name: "load" })],
      }),
    ).toEqual([{ key: "future:next", name: "", generic: true }]);
  });
});

describe("workflowStepTitle", () => {
  it("names a step by its stage and drops its model suffix", () => {
    expect(workflowStepTitle("commander-triage-hydrogen")).toBe("Triage");
    expect(workflowStepTitle("approve-plan-0")).toBe("Plan approval");
    expect(workflowStepTitle("plan")).toBe("Plan");
    expect(workflowStepTitle("replan")).toBe("Replan");
    expect(workflowStepTitle("review-review-composer-1")).toBe("Code review 1");
  });

  it("keeps a number when parallel steps share a stage", () => {
    expect(workflowStepTitle("implement-1-deepseek")).toBe("Implementation 1");
    expect(workflowStepTitle("implement-2-beta")).toBe("Implementation 2");
    expect(workflowStepTitle("fix-1")).toBe("Fix 1");
  });

  it("leaves a name it does not know untouched", () => {
    expect(workflowStepTitle("gather-context")).toBe("gather-context");
  });
});
