import type { WorkflowQuestion, WorkflowRun, WorkflowStep } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  buildWorkflowInterventionPrompt,
  inferUpcomingWorkflowSteps,
} from "./components/workflows/workflowUpcomingSteps";
import {
  isWorkflowRunAcknowledged,
  isWorkflowRunAcknowledgeable,
  partitionThreadWorkflowRuns,
  useWorkflowAckStore,
  workflowAckKey,
} from "./workflowAckStore";

const run = (input: Partial<WorkflowRun> & { readonly runId: string }): WorkflowRun => ({
  workflow: "review",
  version: 1,
  title: input.runId,
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  endedAt: null,
  ...input,
});

const question = (runId: string): WorkflowQuestion => ({
  runId,
  name: "approve",
  request: { title: "Approve?" },
  askedAt: "2026-01-01T00:00:00.000Z",
  thread: null,
});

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

beforeEach(() => {
  useWorkflowAckStore.getState().clear();
});

describe("isWorkflowRunAcknowledged", () => {
  const map = { [workflowAckKey("env", "run")]: "t1" };

  it("never treats a run that is still going as confirmed", () => {
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "running", updatedAt: "t1" }),
        "env",
        map,
      ),
    ).toBe(false);
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "waiting", updatedAt: "t1" }),
        "env",
        map,
      ),
    ).toBe(false);
  });

  it("treats cancelled and skipped runs as confirmed without a stored stamp", () => {
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "cancelled", endedAt: "t1" }),
        "env",
        {},
      ),
    ).toBe(true);
    expect(
      isWorkflowRunAcknowledged(run({ runId: "run", status: "skipped", endedAt: "t1" }), "env", {}),
    ).toBe(true);
  });

  it("confirms completed, paused, and stopped runs only when the stored stamp still matches", () => {
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "completed", updatedAt: "t1", endedAt: "t1" }),
        "env",
        map,
      ),
    ).toBe(true);
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "paused", updatedAt: "t1" }),
        "env",
        map,
      ),
    ).toBe(true);
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "stopped", updatedAt: "t1", endedAt: "t1" }),
        "env",
        map,
      ),
    ).toBe(true);
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "completed", updatedAt: "t2", endedAt: "t2" }),
        "env",
        map,
      ),
    ).toBe(false);
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "paused", updatedAt: "t2" }),
        "other",
        map,
      ),
    ).toBe(false);
  });

  it("surfaces a paused run again after a retry moves its updatedAt", () => {
    expect(isWorkflowRunAcknowledgeable(run({ runId: "run", status: "paused" }))).toBe(true);
    expect(isWorkflowRunAcknowledgeable(run({ runId: "run", status: "running" }))).toBe(false);
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "running", updatedAt: "t2" }),
        "env",
        map,
      ),
    ).toBe(false);
    expect(
      isWorkflowRunAcknowledged(
        run({ runId: "run", status: "paused", updatedAt: "t2" }),
        "env",
        map,
      ),
    ).toBe(false);
  });
});

describe("useWorkflowAckStore", () => {
  it("keeps the same state when the stored stamp does not change", () => {
    useWorkflowAckStore.getState().acknowledge("env", "run", "t1");
    const stored = useWorkflowAckStore.getState();
    useWorkflowAckStore.getState().acknowledge("env", "run", "t1");
    expect(useWorkflowAckStore.getState()).toBe(stored);
    useWorkflowAckStore.getState().unacknowledge("env", "missing");
    expect(useWorkflowAckStore.getState()).toBe(stored);
  });

  it("persists a confirmation and forgets it", async () => {
    useWorkflowAckStore.getState().acknowledge("env-a", "run-1", "t1");
    useWorkflowAckStore.getState().acknowledge("env-b", "run-1", "t9");
    const storage = useWorkflowAckStore.persist.getOptions().storage;
    const stored = (await storage?.getItem("t3code:workflow-ack:v1")) as {
      readonly state: { readonly acknowledgedByRunKey: Readonly<Record<string, string>> };
    } | null;
    expect(stored?.state.acknowledgedByRunKey).toEqual({
      [workflowAckKey("env-a", "run-1")]: "t1",
      [workflowAckKey("env-b", "run-1")]: "t9",
    });
    expect(useWorkflowAckStore.persist.getOptions().name).toBe("t3code:workflow-ack:v1");

    useWorkflowAckStore.getState().unacknowledge("env-a", "run-1");
    expect(useWorkflowAckStore.getState().acknowledgedByRunKey).toEqual({
      [workflowAckKey("env-b", "run-1")]: "t9",
    });
    useWorkflowAckStore.getState().clear();
    expect(useWorkflowAckStore.getState().acknowledgedByRunKey).toEqual({});
    const cleared = (await storage?.getItem("t3code:workflow-ack:v1")) as {
      readonly state: { readonly acknowledgedByRunKey: Readonly<Record<string, string>> };
    } | null;
    expect(cleared?.state.acknowledgedByRunKey).toEqual({});
  });
});

describe("partitionThreadWorkflowRuns", () => {
  const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

  it("orders needs-you, then work in progress, then unconfirmed pauses and endings", () => {
    const acknowledgedByRunKey = {
      [workflowAckKey("env", "paused-acked")]: at(4),
      [workflowAckKey("env", "done-acked")]: at(3),
    };
    const { attention, history } = partitionThreadWorkflowRuns({
      environmentId: "env",
      acknowledgedByRunKey,
      questions: [question("ask-old"), question("ask-new")],
      runs: [
        run({ runId: "done-old", status: "completed", updatedAt: at(1), endedAt: at(1) }),
        run({ runId: "paused-old", status: "paused", updatedAt: at(2) }),
        run({ runId: "done-acked", status: "completed", updatedAt: at(3), endedAt: at(3) }),
        run({ runId: "paused-acked", status: "paused", updatedAt: at(4) }),
        run({ runId: "active-old", status: "running", updatedAt: at(5) }),
        run({ runId: "ask-old", status: "waiting", updatedAt: at(6) }),
        run({ runId: "stopped-new", status: "stopped", updatedAt: at(7), endedAt: at(7) }),
        run({ runId: "active-new", status: "waiting", updatedAt: at(8) }),
        run({ runId: "paused-new", status: "paused", updatedAt: at(9) }),
        run({ runId: "ask-new", status: "running", updatedAt: at(10) }),
        run({ runId: "cancelled", status: "cancelled", updatedAt: at(11), endedAt: at(11) }),
        run({ runId: "skipped", status: "skipped", updatedAt: at(12) }),
        run({ runId: "stale", status: "completed", updatedAt: at(13), endedAt: at(13) }),
      ],
    });
    expect(attention.map((entry) => entry.runId)).toEqual([
      "ask-new",
      "ask-old",
      "active-new",
      "active-old",
      "paused-new",
      "paused-old",
      "stale",
      "stopped-new",
      "done-old",
    ]);
    expect(history.map((entry) => entry.runId)).toEqual([
      "skipped",
      "cancelled",
      "paused-acked",
      "done-acked",
    ]);
  });

  it("keeps a run that still has an open question out of history", () => {
    const { attention, history } = partitionThreadWorkflowRuns({
      environmentId: "env",
      questions: [question("asking")],
      acknowledgedByRunKey: { [workflowAckKey("env", "asking")]: "t1" },
      runs: [run({ runId: "asking", status: "cancelled", updatedAt: "t1", endedAt: "t1" })],
    });
    expect(attention.map((entry) => entry.runId)).toEqual(["asking"]);
    expect(history).toEqual([]);
  });
});

describe("inferUpcomingWorkflowSteps", () => {
  const open = { endedAt: null, workflow: "commander", status: "running" as const };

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

describe("buildWorkflowInterventionPrompt", () => {
  const base = run({
    runId: "run-1",
    workflow: "review",
    title: "Review the change",
    status: "paused",
    detail: "the run stopped",
    result: { verdict: "needs work" },
  });

  it("names the run and prefers the failed step while it is paused", () => {
    const prompt = buildWorkflowInterventionPrompt({
      run: base,
      steps: [
        step({
          name: "implement",
          kind: "agent",
          status: "failed",
          detail: "tests failed",
          said: "I am done",
        }),
      ],
    });
    expect(prompt).toContain("Run: run-1");
    expect(prompt).toContain("Workflow: review");
    expect(prompt).toContain("Title: Review the change");
    expect(prompt).toContain("Status: paused");
    expect(prompt).toContain("Summary:\ntests failed");
    expect(prompt).not.toContain("needs work");
  });

  it("uses the result, then what the agent said, then the run detail", () => {
    expect(
      buildWorkflowInterventionPrompt({
        run: { ...base, status: "completed" },
        steps: [step({ name: "implement", kind: "agent", said: "shipped" })],
      }),
    ).toContain("Summary:\nverdict: needs work");

    const said = "x".repeat(320);
    const fromSaid = buildWorkflowInterventionPrompt({
      run: { ...base, status: "stopped", detail: "gave up", result: null },
      steps: [step({ name: "implement", kind: "agent", said })],
    });
    expect(fromSaid).toContain(`Summary:\n${"x".repeat(300)}…`);
    expect(fromSaid).not.toContain("x".repeat(301));

    expect(
      buildWorkflowInterventionPrompt({
        run: { ...base, status: "stopped", detail: "gave up", result: null },
        steps: [],
      }),
    ).toContain("Summary:\ngave up");
  });
});
