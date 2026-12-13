import {
  isThreadVisibleWorkflowRun,
  mergeThreadWorkflowRuns,
  readWorkflowQuestion,
  workflowRunState,
} from "@t3tools/client-runtime/workflows";
import type { ScopedThreadRef, WorkflowQuestion, WorkflowRun } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, WorkflowIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";

import { useThreadWorkflowStartedRunIds } from "../chat/useThreadWorkflowRuns";
import {
  useWorkflowSecondNow,
  workflowStatusDotClass,
  WorkflowMark,
} from "../chat/ThreadWorkflowTimelineCard";
import { useWorkflowEnvironmentIds } from "./useWorkflowEnvironmentIds";

export function ThreadWorkflowsPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, threadId } = threadRef;
  const startedRunIds = useThreadWorkflowStartedRunIds();
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);

  const live = useEnvironmentQuery(
    enabled ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );
  const about = useEnvironmentQuery(
    enabled
      ? serverEnvironment.workflowRunsAbout({ environmentId, input: { subject: threadId } })
      : null,
  );
  const merged = enabled
    ? mergeThreadWorkflowRuns(live.data ?? undefined, about.data ?? undefined, threadId)
    : { runs: [], questions: [] };
  const visibleRuns = merged.runs.filter((run) => isThreadVisibleWorkflowRun(run, startedRunIds));
  const nowMs = useWorkflowSecondNow(visibleRuns.some((run) => run.endedAt === null));

  if (!enabled) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground">
        <T>Workflows are turned off for this environment.</T>
      </div>
    );
  }

  const openQuestionsByRun = new Map<string, WorkflowQuestion>(
    merged.questions.map((question) => [question.runId, question] as const),
  );
  const sorted = visibleRuns
    .slice()
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || right.runId.localeCompare(left.runId),
    );

  const needsYou = sorted.filter((run) => openQuestionsByRun.has(run.runId));
  const active = sorted.filter((run) => !openQuestionsByRun.has(run.runId) && run.endedAt === null);
  const previous = sorted.filter(
    (run) => !openQuestionsByRun.has(run.runId) && run.endedAt !== null,
  );

  if (sorted.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <WorkflowIcon className="size-7 text-muted-foreground/50" />
        <p className="text-sm font-medium text-foreground">
          <T>No workflows in this thread</T>
        </p>
        <p className="max-w-xs text-xs text-muted-foreground">
          <T>Choose a workflow from the composer to start one from this thread.</T>
        </p>
      </div>
    );
  }

  const renderSection = (title: string, runs: ReadonlyArray<WorkflowRun>) => {
    if (runs.length === 0) return null;
    return (
      <section className="space-y-1.5">
        <h3 className="px-2 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
          {title}
        </h3>
        <ul className="space-y-1">
          {runs.map((run) => {
            const openQuestion = openQuestionsByRun.get(run.runId) ?? null;
            const state = workflowRunState(
              {
                run,
                children: [],
                questions: openQuestion === null ? [] : [openQuestion],
              },
              m,
            );
            const dotClass = workflowStatusDotClass({
              run,
              hasOpenQuestion: openQuestion !== null,
              latestStepFailed: run.progress?.step?.status === "failed",
            });
            const startMs = Date.parse(run.startedAt);
            const endMs = run.endedAt === null ? nowMs : Date.parse(run.endedAt);
            const elapsed =
              Number.isFinite(startMs) && Number.isFinite(endMs)
                ? formatDuration(Math.max(0, endMs - startMs), m)
                : null;
            const stepName = run.progress?.step?.name ?? null;
            const summaryLine =
              openQuestion !== null
                ? readWorkflowQuestion(openQuestion).title
                : stepName !== null && run.endedAt === null
                  ? `${run.workflow} · ${stepName}`
                  : run.workflow;
            return (
              <li key={run.runId}>
                <button
                  type="button"
                  onClick={() =>
                    useRightPanelStore
                      .getState()
                      .openWorkflowRun(
                        threadRef,
                        { environmentId, runId: run.runId, title: run.title },
                        { placement: "alongside" },
                      )
                  }
                  className={cn(
                    "group/wf-panel-row flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent/60",
                    openQuestion !== null && "bg-warning-surface/60 hover:bg-warning-surface",
                  )}
                >
                  <WorkflowMark name={run.workflow} dotClass={dotClass} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-foreground">
                      {run.title}
                    </span>
                    <span className="block truncate text-2xs text-muted-foreground">
                      {summaryLine}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span
                      className={cn(
                        "text-2xs font-medium",
                        openQuestion !== null
                          ? "text-info-foreground"
                          : run.status === "paused" || run.status === "stopped"
                            ? "text-destructive"
                            : "text-muted-foreground",
                      )}
                    >
                      {openQuestion !== null
                        ? gt({ context: "the workflow run waits on a person" })`Needs you`
                        : state.word}
                    </span>
                    {elapsed === null ? null : (
                      <span className="text-2xs text-muted-foreground tabular-nums">{elapsed}</span>
                    )}
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover/wf-panel-row:text-foreground"
                    />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    );
  };

  return (
    <div className="h-full overflow-y-auto p-3">
      <div className="space-y-4">
        {renderSection(gt({ context: "workflow runs waiting on a person" })`Needs you`, needsYou)}
        {renderSection(gt({ context: "workflow runs currently running" })`Active`, active)}
        {renderSection(gt({ context: "workflow runs already finished" })`Previous`, previous)}
      </div>
    </div>
  );
}
