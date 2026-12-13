import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { workflowStatusDotClass } from "./ThreadWorkflowTimelineCard";
import {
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

  it("drops dismissed, acknowledged, cancelled, and skipped runs", () => {
    const notices = threadWorkflowNotices({
      runs: [
        run({ runId: "skipped", status: "skipped" }),
        run({ runId: "mine", status: "skipped" }),
        run({ runId: "cancelled", status: "cancelled", endedAt: "2026-01-01T00:02:00.000Z" }),
        run({ runId: "dismissed", status: "completed", endedAt: "2026-01-01T00:02:00.000Z" }),
        run({
          runId: "acked",
          status: "completed",
          updatedAt: "2026-01-01T00:03:00.000Z",
          endedAt: "2026-01-01T00:03:00.000Z",
        }),
        run({
          runId: "kept",
          status: "stopped",
          updatedAt: "2026-01-01T00:04:00.000Z",
          endedAt: "2026-01-01T00:04:00.000Z",
        }),
        run({ runId: "asking", status: "skipped" }),
      ],
      questions: [question({ runId: "asking" })],
      startedRunIds: new Set(["mine"]),
      dismissedRunIds: new Set(["dismissed"]),
      environmentId: "env",
      acknowledgedByRunKey: {
        "env\u0000acked": "2026-01-01T00:03:00.000Z",
      },
    });
    expect(notices.map((notice) => notice.run.runId)).toEqual(["asking", "kept"]);
  });

  it("brings a confirmed run back when a retry changes its updatedAt", () => {
    const acknowledged = {
      "env\u0000paused": "2026-01-01T00:01:00.000Z",
    };
    expect(
      threadWorkflowNotices({
        runs: [
          run({
            runId: "paused",
            status: "paused",
            updatedAt: "2026-01-01T00:01:00.000Z",
          }),
        ],
        questions: [],
        startedRunIds: new Set(),
        environmentId: "env",
        acknowledgedByRunKey: acknowledged,
      }),
    ).toEqual([]);
    expect(
      threadWorkflowNotices({
        runs: [
          run({
            runId: "paused",
            status: "running",
            updatedAt: "2026-01-01T00:02:00.000Z",
          }),
        ],
        questions: [],
        startedRunIds: new Set(),
        environmentId: "env",
        acknowledgedByRunKey: acknowledged,
      }).map((notice) => notice.kind),
    ).toEqual(["active"]);
    expect(
      threadWorkflowNotices({
        runs: [
          run({
            runId: "paused",
            status: "paused",
            updatedAt: "2026-01-01T00:03:00.000Z",
          }),
        ],
        questions: [],
        startedRunIds: new Set(),
        environmentId: "env",
        acknowledgedByRunKey: acknowledged,
      }).map((notice) => [notice.kind, notice.run.runId]),
    ).toEqual([["paused", "paused"]]);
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
        run({ runId: "cancelled", status: "cancelled", endedAt: "2026-01-01T00:02:00.000Z" }),
        run({ runId: "skipped", status: "skipped" }),
      ],
      questions: [],
      startedRunIds: new Set(),
      environmentId: "env",
      acknowledgedByRunKey: {},
    });
    expect(notices.map((notice) => [notice.kind, notice.run.runId])).toEqual([
      ["active", "working"],
      ["ended", "ended"],
      ["ended", "stopped"],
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
