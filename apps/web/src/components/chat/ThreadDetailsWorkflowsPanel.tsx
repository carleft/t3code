import {
  isThreadVisibleWorkflowRun,
  mergeThreadWorkflowRuns,
  readWorkflowQuestion,
  workflowRunState,
} from "@t3tools/client-runtime/workflows";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, PanelRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { WorkflowAskForm } from "../workflows/WorkflowAskForm";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { useThreadWorkflowStartedRunIds } from "./useThreadWorkflowRuns";
import {
  useWorkflowSecondNow,
  workflowStatusDotClass,
  WorkflowMark,
} from "./ThreadWorkflowTimelineCard";

export function ThreadDetailsWorkflowsPanel({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const m = useMessages();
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
  if (!enabled || (visibleRuns.length === 0 && merged.questions.length === 0)) {
    return null;
  }

  const ref = scopeThreadRef(environmentId, threadId);
  const sortedRuns = visibleRuns.slice().sort((left, right) => {
    const leftOpen = left.endedAt === null ? 0 : 1;
    const rightOpen = right.endedAt === null ? 0 : 1;
    if (leftOpen !== rightOpen) return leftOpen - rightOpen;
    return right.updatedAt.localeCompare(left.updatedAt) || right.runId.localeCompare(left.runId);
  });
  const runningCount = sortedRuns.filter((run) => run.endedAt === null).length;
  const openQuestionsByRun = new Map(
    merged.questions.map((question) => [question.runId, question] as const),
  );

  return (
    <ThreadDetailsSection
      headingId="thread-details-workflows-heading"
      title={runningCount > 0 ? gt`Workflows · ${{ runningCount }} running` : gt`Workflows`}
      actions={
        <SharedTooltipTrigger
          render={
            <ThreadDetailsControl
              size="icon-xs"
              variant="ghost"
              part="icon"
              aria-label={gt`Open workflows in panel`}
              onClick={() => useRightPanelStore.getState().open(ref, "workflows")}
            />
          }
          label={gt`Open workflows in panel`}
          side="left"
        >
          <PanelRightIcon className="size-3.5" />
        </SharedTooltipTrigger>
      }
    >
      <div data-thread-workflows-panel className="max-h-72 overflow-y-auto">
        <ul className="space-y-1">
          {sortedRuns.slice(0, 3).map((run) => {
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
                <ThreadDetailsControl
                  size="sm"
                  variant="ghost"
                  part="row"
                  panel
                  className="group/wf-detail-row w-full justify-between"
                  onClick={() =>
                    useRightPanelStore
                      .getState()
                      .openWorkflowRun(
                        ref,
                        { environmentId, runId: run.runId, title: run.title },
                        { placement: "alongside" },
                      )
                  }
                >
                  <WorkflowMark name={run.workflow} dotClass={dotClass} />
                  <span className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-xs font-medium text-foreground">
                      {run.title}
                    </span>
                    <span className="block truncate text-2xs text-muted-foreground">
                      {summaryLine}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "shrink-0 text-2xs font-medium",
                      openQuestion !== null
                        ? "text-info-foreground"
                        : run.status === "paused"
                          ? "text-destructive"
                          : "text-muted-foreground",
                    )}
                  >
                    {openQuestion !== null
                      ? gt({ context: "the workflow run waits on a person" })`Needs you`
                      : state.word}
                  </span>
                  {elapsed === null ? null : (
                    <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                      {elapsed}
                    </span>
                  )}
                  <ChevronRightIcon
                    aria-hidden
                    className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover/wf-detail-row:text-foreground"
                  />
                </ThreadDetailsControl>
              </li>
            );
          })}
        </ul>

        {merged.questions.length === 0 ? null : (
          <div className="mt-2 space-y-2">
            {merged.questions.map((question) => (
              <div
                key={`${question.runId}:${question.name}`}
                className="rounded-lg border border-warning/30 bg-warning-surface p-2.5"
              >
                <p className="mb-1 text-2xs font-medium text-warning-foreground">
                  {gt({ context: "the workflow run waits on a person" })`Needs you`}
                </p>
                <WorkflowAskForm environmentId={environmentId} question={question} />
              </div>
            ))}
          </div>
        )}
      </div>
    </ThreadDetailsSection>
  );
}
