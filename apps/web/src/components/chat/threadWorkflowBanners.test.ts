import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { workflowStatusDotClass } from "./ThreadWorkflowTimelineCard";
import {
  partitionThreadWorkflowRuns,
  threadWorkflowBannerNotices,
  threadWorkflowNotices,
  threadWorkflowSeen,
  threadWorkflowTransitions,
} from "./threadWorkflowBanners";

const run = (input: Partial<WorkflowRun> & { readonly runId: string }): WorkflowRun => ({
  workflow: "review",
  version: 1,
  title: "Review",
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

const question = (input: {
  readonly runId: string;
  readonly name?: string;
  readonly choices?: ReadonlyArray<string>;
  readonly requireReason?: boolean;
}): WorkflowQuestion => ({
  runId: input.runId,
  name: input.name ?? "approve",
  request: {
    title: "Approve?",
    choices: input.choices ?? ["yes", "no"],
    choiceDetails: (input.choices ?? ["yes", "no"]).map((value) => ({
      value,
      ...(input.requireReason ? { requireReason: true } : {}),
    })),
  },
  askedAt: "2026-01-01T00:00:00.000Z",
  thread: null,
});

describe("threadWorkflowNotices", () => {
  it("puts a question first, then a pause, then work, then how it ended", () => {
    const notices = threadWorkflowNotices({
      runs: [
        run({ runId: "ended", status: "completed", updatedAt: "2026-01-01T00:04:00.000Z" }),
        run({ runId: "working", updatedAt: "2026-01-01T00:03:00.000Z" }),
        run({ runId: "paused", status: "paused", updatedAt: "2026-01-01T00:02:00.000Z" }),
        run({ runId: "asking", updatedAt: "2026-01-01T00:01:00.000Z" }),
      ],
      questions: [question({ runId: "asking" })],
      startedRunIds: new Set(),
      dismissedRunIds: new Set(),
    });
    expect(notices.map((notice) => [notice.kind, notice.run.runId])).toEqual([
      ["question", "asking"],
      ["paused", "paused"],
      ["active", "working"],
      ["ended", "ended"],
    ]);
  });

  it("offers quick choices only for at most two options that need no reason", () => {
    const [two] = threadWorkflowNotices({
      runs: [run({ runId: "a" })],
      questions: [question({ runId: "a" })],
      startedRunIds: new Set(),
      dismissedRunIds: new Set(),
    });
    expect(two).toMatchObject({ kind: "question", quickChoices: ["yes", "no"] });

    const [three] = threadWorkflowNotices({
      runs: [run({ runId: "a" })],
      questions: [question({ runId: "a", choices: ["yes", "no", "later"] })],
      startedRunIds: new Set(),
      dismissedRunIds: new Set(),
    });
    expect(three).toMatchObject({ kind: "question", quickChoices: [] });

    const [reasoned] = threadWorkflowNotices({
      runs: [run({ runId: "a" })],
      questions: [question({ runId: "a", requireReason: true })],
      startedRunIds: new Set(),
      dismissedRunIds: new Set(),
    });
    expect(reasoned).toMatchObject({ kind: "question", quickChoices: [] });
  });

  it("drops dismissed runs and leaves endings for the banner filter", () => {
    const notices = threadWorkflowNotices({
      runs: [
        run({ runId: "skipped", status: "skipped", updatedAt: "2026-01-01T00:01:00.000Z" }),
        run({ runId: "mine", status: "skipped", updatedAt: "2026-01-01T00:00:00.000Z" }),
        run({
          runId: "cancelled",
          status: "cancelled",
          updatedAt: "2026-01-01T00:02:00.000Z",
          endedAt: "2026-01-01T00:02:00.000Z",
        }),
        run({
          runId: "dismissed",
          status: "completed",
          updatedAt: "2026-01-01T00:05:00.000Z",
          endedAt: "2026-01-01T00:05:00.000Z",
        }),
        run({
          runId: "kept",
          status: "stopped",
          updatedAt: "2026-01-01T00:04:00.000Z",
          endedAt: "2026-01-01T00:04:00.000Z",
        }),
        run({ runId: "asking", status: "skipped", updatedAt: "2026-01-01T00:03:00.000Z" }),
      ],
      questions: [question({ runId: "asking" })],
      startedRunIds: new Set(["mine"]),
      dismissedRunIds: new Set(["dismissed"]),
    });
    expect(notices.map((notice) => notice.run.runId)).toEqual([
      "asking",
      "kept",
      "cancelled",
      "skipped",
      "mine",
    ]);
  });
});

describe("partitionThreadWorkflowRuns", () => {
  const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

  it("keeps open work and pauses, and archives every ending", () => {
    const { attention, history } = partitionThreadWorkflowRuns({
      questions: [question({ runId: "ask-old" }), question({ runId: "ask-new" })],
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
      "paused-acked",
      "paused-old",
    ]);
    expect(history.map((entry) => entry.runId)).toEqual([
      "stale",
      "skipped",
      "cancelled",
      "stopped-new",
      "done-acked",
      "done-old",
    ]);
  });

  it("keeps a run that still has an open question out of history", () => {
    const { attention, history } = partitionThreadWorkflowRuns({
      questions: [question({ runId: "asking" })],
      runs: [run({ runId: "asking", status: "cancelled", endedAt: "t1" })],
    });
    expect(attention.map((entry) => entry.runId)).toEqual(["asking"]);
    expect(history).toEqual([]);
  });
});

describe("threadWorkflowTransitions", () => {
  it("says nothing on a first look, whatever the runs already did", () => {
    expect(
      threadWorkflowTransitions(null, {
        runs: [run({ runId: "a", status: "paused" }), run({ runId: "b", status: "completed" })],
        questions: [question({ runId: "a" })],
      }),
    ).toEqual([]);
  });

  it("reports a new question, a pause and an end, once each", () => {
    const before = threadWorkflowSeen({
      runs: [run({ runId: "asking" }), run({ runId: "pausing" }), run({ runId: "ending" })],
      questions: [],
    });
    const after = threadWorkflowTransitions(before, {
      runs: [
        run({ runId: "asking" }),
        run({ runId: "pausing", status: "paused" }),
        run({ runId: "ending", status: "completed" }),
      ],
      questions: [question({ runId: "asking" })],
    });
    expect(after.map((entry) => [entry.runId, entry.kind])).toEqual([
      ["asking", "question"],
      ["pausing", "paused"],
      ["ending", "ended"],
    ]);
    // The same frame again is not a change.
    const seen = threadWorkflowSeen({
      runs: [
        run({ runId: "asking" }),
        run({ runId: "pausing", status: "paused" }),
        run({ runId: "ending", status: "completed" }),
      ],
      questions: [question({ runId: "asking" })],
    });
    expect(threadWorkflowTransitions(seen, { runs: [], questions: [] })).toEqual([]);
  });

  it("announces a run this session started that is already asking on the first look", () => {
    expect(
      threadWorkflowTransitions(null, {
        runs: [
          run({ runId: "mine", status: "paused" }),
          run({ runId: "old", status: "completed" }),
        ],
        questions: [question({ runId: "mine", name: "ship" })],
        startedRunIds: new Set(["mine"]),
      }).map((entry) => [entry.runId, entry.kind, entry.questionName]),
    ).toEqual([["mine", "question", "ship"]]);
  });

  it("says nothing about a run it never saw, and nothing about a status it does not announce", () => {
    const before = threadWorkflowSeen({
      runs: [run({ runId: "known", status: "running" })],
      questions: [],
    });
    expect(
      threadWorkflowTransitions(before, {
        runs: [
          run({ runId: "known", status: "waiting" }),
          run({ runId: "new", status: "completed" }),
        ],
        questions: [],
      }),
    ).toEqual([]);
  });
});

describe("threadWorkflowBannerNotices", () => {
  it("keeps an unconfirmed ending even when the thread also shows that run as a card", () => {
    const notices = threadWorkflowNotices({
      runs: [
        run({
          runId: "ended",
          status: "completed",
          updatedAt: "2026-01-01T00:04:00.000Z",
          endedAt: "2026-01-01T00:04:00.000Z",
        }),
        run({
          runId: "stopped",
          status: "stopped",
          updatedAt: "2026-01-01T00:03:00.000Z",
          endedAt: "2026-01-01T00:03:00.000Z",
        }),
        run({ runId: "working" }),
        run({
          runId: "cancelled",
          status: "cancelled",
          updatedAt: "2026-01-01T00:02:00.000Z",
          endedAt: "2026-01-01T00:02:00.000Z",
        }),
        run({ runId: "skipped", status: "skipped" }),
      ],
      questions: [],
      startedRunIds: new Set(),
    });
    expect(notices.map((notice) => [notice.kind, notice.run.runId])).toEqual([
      ["active", "working"],
      ["ended", "ended"],
      ["ended", "stopped"],
      ["ended", "cancelled"],
      ["ended", "skipped"],
    ]);
    expect(
      threadWorkflowBannerNotices(notices, true).map((notice) => [notice.kind, notice.run.runId]),
    ).toEqual([
      ["active", "working"],
      ["ended", "ended"],
      ["ended", "stopped"],
    ]);
    expect(threadWorkflowBannerNotices(notices, false)).toEqual(
      threadWorkflowBannerNotices(notices, true),
    );
  });

  it("drops a cancelled or skipped ending that still reached the banner list", () => {
    const notices = [
      { kind: "ended" as const, run: run({ runId: "cancelled", status: "cancelled" }) },
      { kind: "ended" as const, run: run({ runId: "skipped", status: "skipped" }) },
      {
        kind: "ended" as const,
        run: run({ runId: "done", status: "completed", endedAt: "2026-01-01T00:02:00.000Z" }),
      },
    ];
    expect(threadWorkflowBannerNotices(notices, true).map((notice) => notice.run.runId)).toEqual([
      "done",
    ]);
  });

  it("hides the status dot for a completed run", () => {
    expect(
      workflowStatusDotClass({
        run: { status: "completed", endedAt: "2026-01-01T00:01:00.000Z" },
        hasOpenQuestion: false,
        latestStepFailed: false,
      }),
    ).toBe("");
  });

  it("keeps dots for work in progress, questions, failures, and other endings", () => {
    expect(
      workflowStatusDotClass({
        run: { status: "running", endedAt: null },
        hasOpenQuestion: false,
        latestStepFailed: false,
      }),
    ).toBe("bg-info");
    expect(
      workflowStatusDotClass({
        run: { status: "running", endedAt: null },
        hasOpenQuestion: true,
        latestStepFailed: false,
      }),
    ).toBe("bg-info");
    expect(
      workflowStatusDotClass({
        run: { status: "paused", endedAt: null },
        hasOpenQuestion: false,
        latestStepFailed: false,
      }),
    ).toBe("bg-destructive");
    expect(
      workflowStatusDotClass({
        run: { status: "cancelled", endedAt: "2026-01-01T00:01:00.000Z" },
        hasOpenQuestion: false,
        latestStepFailed: false,
      }),
    ).toBe("bg-muted-foreground");
  });
});
