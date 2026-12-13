import {
  isThreadVisibleWorkflowRun,
  mergeThreadWorkflowRuns,
  readWorkflowQuestion,
  workflowRunState,
} from "@t3tools/client-runtime/workflows";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId, WorkflowRun } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, PanelRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { partitionThreadWorkflowRuns, useWorkflowAckStore } from "~/workflowAckStore";

import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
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
  const [historyOpen, setHistoryOpen] = useState(false);
  const acknowledgedByRunKey = useWorkflowAckStore((state) => state.acknowledgedByRunKey);
  const merged = enabled
    ? mergeThreadWorkflowRuns(live.data ?? undefined, about.data ?? undefined, threadId)
    : { runs: [], questions: [] };
  const visibleRuns = merged.runs.filter((run) => isThreadVisibleWorkflowRun(run, startedRunIds));
  const nowMs = useWorkflowSecondNow(visibleRuns.some((run) => run.endedAt === null));
  if (!enabled || (visibleRuns.length === 0 && merged.questions.length === 0)) {
    return null;
  }

  const ref = scopeThreadRef(environmentId, threadId);
  const { attention, history } = partitionThreadWorkflowRuns({
    environmentId,
    runs: visibleRuns,
    questions: merged.questions,
    acknowledgedByRunKey,
  });
  const runningCount = attention.filter(
    (run) => run.endedAt === null && run.status !== "paused",
  ).length;
  const openQuestionsByRun = new Map(
    merged.questions.map((question) => [question.runId, question] as const),
  );
  const openRun = (run: WorkflowRun) => {
    useRightPanelStore
      .getState()
      .openWorkflowRun(
        ref,
        { environmentId, runId: run.runId, title: run.title },
        { placement: "alongside" },
      );
  };
  const renderRun = (run: WorkflowRun) => {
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
      <li
        key={run.runId}
        className={openQuestion !== null ? "rounded-lg bg-warning-surface/60" : undefined}
      >
        <ThreadDetailsControl
          size="sm"
          variant="ghost"
          part="row"
          panel
          className="group/wf-detail-row w-full justify-between"
          onClick={() => openRun(run)}
        >
          <WorkflowMark name={run.workflow} dotClass={dotClass} />
          <span className="min-w-0 flex-1 text-left">
            <span className="block truncate text-xs font-medium text-foreground">{run.title}</span>
            <span className="block truncate text-2xs text-muted-foreground">{summaryLine}</span>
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
            <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{elapsed}</span>
          )}
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover/wf-detail-row:text-foreground"
          />
        </ThreadDetailsControl>
      </li>
    );
  };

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
        {attention.length === 0 ? null : (
          <ul className="space-y-1">{attention.map((run) => renderRun(run))}</ul>
        )}
        {history.length === 0 ? null : (
          <Collapsible open={historyOpen} onOpenChange={setHistoryOpen}>
            <CollapsibleSectionHeader
              variant="panel"
              expanded={historyOpen}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              {gt`History (${{ count: history.length }})`}
            </CollapsibleSectionHeader>
            <CollapsiblePanel>
              <ul className="space-y-1">{history.map((run) => renderRun(run))}</ul>
            </CollapsiblePanel>
          </Collapsible>
        )}
      </div>
    </ThreadDetailsSection>
  );
}
