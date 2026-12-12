import { mergeThreadWorkflowRuns } from "@t3tools/client-runtime/workflows";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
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
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [started, setStarted] = useState<ReadonlySet<string>>(() => new Set());
  const dismiss = useStableCallback((runId: string) =>
    setDismissed((current) => new Set(current).add(runId)),
  );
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
    // An empty merge while the lists are still loading is not a look: recording it would
    // hide a run that is already waiting by the time the first frame arrives.
    const awaitingFirstFrame =
      liveData === null && aboutData === null && (live.isPending || about.isPending);
    if (awaitingFirstFrame) return;
    const previous = seenRef.current?.threadId === threadId ? seenRef.current.seen : null;
    for (const transition of threadWorkflowTransitions(previous, {
      ...merged,
      startedRunIds: started,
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
  return {
    notices: threadWorkflowNotices({
      runs: merged.runs,
      questions: merged.questions,
      startedRunIds: started,
      dismissedRunIds: dismissed,
    }),
    dismiss,
    markStarted,
  };
}
