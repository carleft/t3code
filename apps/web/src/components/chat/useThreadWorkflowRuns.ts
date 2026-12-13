import {
  mergeThreadWorkflowRuns,
  projectThreadWorkflowTimeline,
  threadWorkflowDetailRunIds,
  type ThreadWorkflowTimelineItem,
} from "@t3tools/client-runtime/workflows";
import type { EnvironmentId, ThreadId, WorkflowRunDetail } from "@t3tools/contracts";
import { msg } from "gt-react";
import {
  createContext,
  createElement,
  Fragment,
  use,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useWorkflowAckStore } from "~/workflowAckStore";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  endedStatusWord,
  threadWorkflowNotices,
  threadWorkflowSeen,
  threadWorkflowTransitions,
  type ThreadWorkflowNotice,
  type ThreadWorkflowSeen,
} from "./threadWorkflowBanners";

const EMPTY_MERGED = { runs: [], questions: [] } as const;
const EMPTY_STARTED_RUN_IDS: ReadonlySet<string> = new Set();

export const ThreadWorkflowStartedRunIdsContext =
  createContext<ReadonlySet<string>>(EMPTY_STARTED_RUN_IDS);

export function useThreadWorkflowStartedRunIds(): ReadonlySet<string> {
  return use(ThreadWorkflowStartedRunIdsContext);
}

/**
 * The workflow runs about this thread, live. The list covers the newest runs of every subject
 * and `about` fills in the ones it has dropped, so a run keeps reporting after it slides out.
 */
export function useThreadWorkflowRuns(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  /** Opens the run beside the thread's other tabs. */
  readonly onOpenRun: (runId: string, title: string) => void;
}): {
  readonly notices: ReadonlyArray<ThreadWorkflowNotice>;
  readonly dismiss: (runId: string) => void;
  /** Marks a run started from this composer, so it stays in view even when skipped. */
  readonly markStarted: (runId: string) => void;
  readonly runs: ReturnType<typeof mergeThreadWorkflowRuns>["runs"];
  readonly questions: ReturnType<typeof mergeThreadWorkflowRuns>["questions"];
  readonly items: ReadonlyArray<ThreadWorkflowTimelineItem>;
  readonly startedRunIds: ReadonlySet<string>;
  readonly enabled: boolean;
  /** Mount this beside the timeline. Each run subscribes on its own, so the hook count stays fixed. */
  readonly detailsBridge: ReactNode;
} {
  const { environmentId, threadId, onOpenRun } = input;
  const workflowEnvironmentIds = useWorkflowEnvironmentIds();
  const enabled = threadId !== null && workflowEnvironmentIds.includes(environmentId);
  const live = useEnvironmentQuery(
    enabled ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );
  const about = useEnvironmentQuery(
    enabled
      ? serverEnvironment.workflowRunsAbout({ environmentId, input: { subject: threadId } })
      : null,
  );
  const liveData = live.data;
  const aboutData = about.data;
  const merged =
    threadId === null
      ? EMPTY_MERGED
      : mergeThreadWorkflowRuns(liveData ?? undefined, aboutData ?? undefined, threadId);
  const [detailsByRunId, setDetailsByRunId] = useState<ReadonlyMap<string, WorkflowRunDetail>>(
    () => new Map(),
  );
  const acknowledgedByRunKey = useWorkflowAckStore((state) => state.acknowledgedByRunKey);
  const onDetail = useStableCallback((runId: string, detail: WorkflowRunDetail | null) => {
    setDetailsByRunId((current) => {
      if (detail === null) {
        if (!current.has(runId)) return current;
        const next = new Map(current);
        next.delete(runId);
        return next;
      }
      if (current.get(runId) === detail) return current;
      const next = new Map(current);
      next.set(runId, detail);
      return next;
    });
  });
  const [started, setStarted] = useState<ReadonlySet<string>>(() => new Set());
  const dismiss = useStableCallback((runId: string) => {
    const run = merged.runs.find((candidate) => candidate.runId === runId);
    if (run === undefined) return;
    useWorkflowAckStore.getState().acknowledge(environmentId, run.runId, run.updatedAt);
  });
  const markStarted = useStableCallback((runId: string) =>
    setStarted((current) => new Set(current).add(runId)),
  );
  // The thread's own look at its runs; null until the first frame arrives, so opening a
  // thread on old finished runs says nothing about them.
  const seenRef = useRef<{
    readonly threadId: string;
    readonly seen: ReadonlyMap<string, ThreadWorkflowSeen>;
  } | null>(null);
  // Each announced change once, even if a later frame repeats what an earlier one already said.
  const announcedRef = useRef<ReadonlySet<string>>(new Set());
  const openRun = useStableCallback(onOpenRun);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announces a run's state change from the live workflow stream, once per change
  useEffect(() => {
    if (!enabled || threadId === null) {
      seenRef.current = null;
      return;
    }
    // A first frame for this thread only records what is there.
    // Either list still loading is not a look: the live list is cached per environment, so
    // recording it before this thread's about snapshot arrives would treat older runs as new.
    const awaitingFirstFrame =
      (liveData === null && live.isPending) || (aboutData === null && about.isPending);
    if (awaitingFirstFrame) return;
    const previous = seenRef.current?.threadId === threadId ? seenRef.current.seen : null;
    const appeared =
      previous === null
        ? []
        : merged.runs.flatMap((run) => (previous.has(run.runId) ? [] : [run.runId]));
    if (appeared.length > 0) {
      setStarted((current) => {
        const next = new Set(current);
        let changed = false;
        for (const runId of appeared) {
          if (!next.has(runId)) {
            next.add(runId);
            changed = true;
          }
        }
        return changed ? next : current;
      });
    }
    const startedForFrame = appeared.length === 0 ? started : new Set([...started, ...appeared]);
    for (const transition of threadWorkflowTransitions(previous, {
      ...merged,
      startedRunIds: startedForFrame,
    })) {
      const key = `${transition.runId}:${transition.kind}:${transition.questionName ?? transition.status ?? ""}`;
      if (announcedRef.current.has(key)) continue;
      announcedRef.current = new Set(announcedRef.current).add(key);
      toastManager.add(
        stackedThreadToast({
          type:
            transition.kind === "question"
              ? "info"
              : transition.kind === "paused"
                ? "warning"
                : transition.status === "completed"
                  ? "success"
                  : "info",
          title:
            transition.kind === "question"
              ? m(msg`Workflow asks: ${{ question: transition.questionTitle ?? transition.title }}`)
              : transition.kind === "paused"
                ? m(msg`Workflow paused: ${{ title: transition.title }}`)
                : m(
                    msg`Workflow ${{ status: endedStatusWord(transition.status) }}: ${{ title: transition.title }}`,
                  ),
          description: transition.workflow,
          actionProps: {
            children: m(msg("View")),
            onClick: () => openRun(transition.runId, transition.title),
          },
        }),
      );
    }
    seenRef.current = { threadId, seen: threadWorkflowSeen(merged) };
  }, [
    enabled,
    threadId,
    merged,
    openRun,
    started,
    live.isPending,
    about.isPending,
    liveData,
    aboutData,
  ]);
  const detailRunIds = enabled ? threadWorkflowDetailRunIds(merged.runs, started) : [];
  const items = projectThreadWorkflowTimeline({
    runs: merged.runs,
    questions: merged.questions,
    detailsByRunId,
    startedRunIds: started,
  });
  return {
    notices: threadWorkflowNotices({
      runs: merged.runs,
      questions: merged.questions,
      startedRunIds: started,
      environmentId,
      acknowledgedByRunKey,
    }),
    dismiss,
    markStarted,
    runs: merged.runs,
    questions: merged.questions,
    items,
    startedRunIds: started,
    enabled,
    detailsBridge: createElement(ThreadWorkflowRunDetailsBridge, {
      environmentId,
      runIds: detailRunIds,
      onDetail,
    }),
  };
}

function ThreadWorkflowRunDetailsBridge({
  environmentId,
  runIds,
  onDetail,
}: {
  readonly environmentId: EnvironmentId;
  readonly runIds: ReadonlyArray<string>;
  readonly onDetail: (runId: string, detail: WorkflowRunDetail | null) => void;
}) {
  return createElement(
    Fragment,
    null,
    runIds.map((runId) =>
      createElement(ThreadWorkflowRunDetailSlot, {
        key: runId,
        environmentId,
        runId,
        onDetail,
      }),
    ),
  );
}

function ThreadWorkflowRunDetailSlot({
  environmentId,
  runId,
  onDetail,
}: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
  readonly onDetail: (runId: string, detail: WorkflowRunDetail | null) => void;
}) {
  const detail = useEnvironmentQuery(
    serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  const report = useStableCallback(onDetail);
  const data = detail.data;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this run's detail into the timeline projection
  useEffect(() => {
    report(runId, data);
    return () => report(runId, null);
  }, [runId, data, report]);
  return null;
}
