import { readWorkflowQuestion, type WorkflowQuestionView } from "@t3tools/client-runtime/workflows";
import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/** What one run needs from the person, in the order a banner shows it. */
export type ThreadWorkflowNotice =
  | {
      readonly kind: "question";
      readonly run: WorkflowRun;
      readonly question: WorkflowQuestion;
      readonly view: WorkflowQuestionView;
      /** The choices this banner can answer itself: at most two, none needing a reason. */
      readonly quickChoices: ReadonlyArray<string>;
    }
  | { readonly kind: "paused"; readonly run: WorkflowRun }
  | { readonly kind: "active"; readonly run: WorkflowRun }
  | { readonly kind: "ended"; readonly run: WorkflowRun };

const RANK: Record<ThreadWorkflowNotice["kind"], number> = {
  question: 0,
  paused: 1,
  active: 2,
  ended: 3,
};

const ENDED_STATUSES = new Set(["completed", "stopped", "cancelled", "skipped"]);

/** One notice per run: what needs a person first, then a pause, then work, then how it ended. */
function noticeOf(
  run: WorkflowRun,
  questions: ReadonlyArray<WorkflowQuestion>,
): ThreadWorkflowNotice | null {
  const question = questions.find((candidate) => candidate.runId === run.runId);
  if (question !== undefined) {
    const view = readWorkflowQuestion(question);
    const quickChoices =
      view.choices.length > 0 &&
      view.choices.length <= 2 &&
      view.choices.every((choice) => !choice.requireReason)
        ? view.choices.map((choice) => choice.value)
        : [];
    return { kind: "question", run, question, view, quickChoices };
  }
  if (run.status === "paused") return { kind: "paused", run };
  if (ENDED_STATUSES.has(run.status)) return { kind: "ended", run };
  return { kind: "active", run };
}

/**
 * The notices for a thread's runs, the one that needs a person first. An open question always
 * stays. A dismissed run stays out. `startedRunIds` remains so a caller can still say which runs
 * this session started.
 */
export function threadWorkflowNotices(input: {
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  /** Runs this session started from this composer. */
  readonly startedRunIds: ReadonlySet<string>;
  readonly dismissedRunIds?: ReadonlySet<string>;
}): ReadonlyArray<ThreadWorkflowNotice> {
  const openQuestionRunIds = new Set(input.questions.map((question) => question.runId));
  const notices = input.runs.flatMap((run) => {
    const hasOpenQuestion = openQuestionRunIds.has(run.runId);
    if (!hasOpenQuestion && input.dismissedRunIds?.has(run.runId) === true) {
      return [];
    }
    const notice = noticeOf(run, input.questions);
    return notice === null ? [] : [notice];
  });
  return notices.sort(
    (left, right) =>
      RANK[left.kind] - RANK[right.kind] ||
      right.run.updatedAt.localeCompare(left.run.updatedAt) ||
      right.run.runId.localeCompare(left.run.runId),
  );
}

const ATTENTION_RANK = (run: Pick<WorkflowRun, "status">): number =>
  run.status === "paused" ? 2 : 1;

/**
 * A thread's runs split the way a subagent's do: what is still open — waiting on a person,
 * running, or paused — stays in the main list, and endings fold into the collapsed history.
 * An open question keeps its run in the main list whatever the run's status says.
 */
export function partitionThreadWorkflowRuns(input: {
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
}): {
  readonly attention: ReadonlyArray<WorkflowRun>;
  readonly history: ReadonlyArray<WorkflowRun>;
} {
  const questionRunIds = new Set(input.questions.map((question) => question.runId));
  const attention: Array<{ readonly run: WorkflowRun; readonly rank: number }> = [];
  const history: WorkflowRun[] = [];
  for (const run of input.runs) {
    if (questionRunIds.has(run.runId)) {
      attention.push({ run, rank: 0 });
      continue;
    }
    if (run.endedAt !== null || ENDED_STATUSES.has(run.status)) {
      history.push(run);
      continue;
    }
    attention.push({ run, rank: ATTENTION_RANK(run) });
  }
  attention.sort(
    (left, right) =>
      left.rank - right.rank ||
      right.run.updatedAt.localeCompare(left.run.updatedAt) ||
      right.run.runId.localeCompare(left.run.runId),
  );
  history.sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || right.runId.localeCompare(left.runId),
  );
  return {
    attention: attention.map((entry) => entry.run),
    history,
  };
}

/** A change worth telling the person about, once, when a run reaches it. */
export type ThreadWorkflowTransition = {
  readonly runId: string;
  readonly title: string;
  readonly workflow: string;
  readonly kind: "question" | "paused" | "ended";
  /** What the run asks, for the question a toast names. */
  readonly questionTitle: string | null;
  /** The question's own name, so two questions with one title stay two toasts. */
  readonly questionName: string | null;
  /** How it ended, for the toast's word. */
  readonly status: string | null;
};

/** What a run looked like the last time the thread saw it, to tell a change from a first look. */
export interface ThreadWorkflowSeen {
  readonly status: string;
  readonly questionKeys: ReadonlyArray<string>;
}

const questionKey = (question: WorkflowQuestion) => `${question.runId}\u0000${question.name}`;

function transitionFor(
  run: WorkflowRun,
  kind: ThreadWorkflowTransition["kind"],
  question: WorkflowQuestion | null,
  status: string | null,
): ThreadWorkflowTransition {
  return {
    runId: run.runId,
    title: run.title,
    workflow: run.workflow,
    kind,
    questionTitle: question === null ? null : readWorkflowQuestion(question).title,
    questionName: question?.name ?? null,
    status,
  };
}

/** A run this session started, seen for the first time already waiting, paused or finished. */
function unseenStartedTransition(
  run: WorkflowRun,
  questions: ReadonlyArray<WorkflowQuestion>,
): ThreadWorkflowTransition | null {
  const open = questions.find((question) => question.runId === run.runId);
  if (open !== undefined) return transitionFor(run, "question", open, null);
  if (run.status === "paused") return transitionFor(run, "paused", null, null);
  if (ENDED_STATUSES.has(run.status)) return transitionFor(run, "ended", null, run.status);
  return null;
}

/**
 * The transitions between two looks at a thread's runs. `previous` being null is the first
 * look: an old finished run says nothing, but a run this session just started can already be
 * waiting or finished by the time that look arrives.
 */
export function threadWorkflowTransitions(
  previous: ReadonlyMap<string, ThreadWorkflowSeen> | null,
  input: {
    readonly runs: ReadonlyArray<WorkflowRun>;
    readonly questions: ReadonlyArray<WorkflowQuestion>;
    /** Runs this session started from this composer. */
    readonly startedRunIds?: ReadonlySet<string>;
  },
): ReadonlyArray<ThreadWorkflowTransition> {
  const transitions: ThreadWorkflowTransition[] = [];
  for (const run of input.runs) {
    const seen = previous?.get(run.runId);
    if (seen === undefined) {
      if (input.startedRunIds?.has(run.runId) !== true) continue;
      const announced = unseenStartedTransition(run, input.questions);
      if (announced !== null) transitions.push(announced);
      continue;
    }
    const open = input.questions.filter((question) => question.runId === run.runId);
    const added = open.find((question) => !seen.questionKeys.includes(questionKey(question)));
    if (added !== undefined) {
      transitions.push(transitionFor(run, "question", added, null));
      continue;
    }
    if (run.status === seen.status) continue;
    if (run.status === "paused") {
      transitions.push(transitionFor(run, "paused", null, null));
      continue;
    }
    if (ENDED_STATUSES.has(run.status)) {
      transitions.push(transitionFor(run, "ended", null, run.status));
    }
  }
  return transitions;
}

/** The look to keep for the next frame, so a later change is told from a first sight. */
export function threadWorkflowSeen(input: {
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
}): ReadonlyMap<string, ThreadWorkflowSeen> {
  const seen = new Map<string, ThreadWorkflowSeen>();
  for (const run of input.runs) {
    seen.set(run.runId, {
      status: run.status,
      questionKeys: input.questions
        .filter((question) => question.runId === run.runId)
        .map(questionKey),
    });
  }
  return seen;
}

/**
 * Notices the banner still shows. A timeline card does not hide an ending the person has not
 * confirmed. Cancelled and skipped endings are not announced here.
 */
export function threadWorkflowBannerNotices(
  notices: ReadonlyArray<ThreadWorkflowNotice>,
  _cardsInTimeline?: boolean,
): ReadonlyArray<ThreadWorkflowNotice> {
  return notices.filter(
    (notice) =>
      notice.kind !== "ended" ||
      (notice.run.status !== "cancelled" && notice.run.status !== "skipped"),
  );
}

/** The word a toast uses for how a run ended. */
export function endedStatusWord(status: string | null, resolve: MessageResolver = m): string {
  if (status === "completed") return resolve(msg("finished"));
  if (status === "stopped") return resolve(msg("stopped"));
  if (status === "cancelled") return resolve(msg("cancelled"));
  if (status === "skipped") return resolve(msg("skipped"));
  return resolve(msg("ended"));
}
