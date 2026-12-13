import { secondTick } from "@t3tools/client-runtime/clock";
import {
  readWorkflowQuestion,
  workflowChip,
  workflowResultLines,
  workflowRunState,
  type ThreadWorkflowTimelineItem,
} from "@t3tools/client-runtime/workflows";
import type { WorkflowRun } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { use, useSyncExternalStore } from "react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";

import { TimelineRowCtx } from "./timelineRowContext";

const CHIP_TONES = [
  "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "bg-rose-500/15 text-rose-700 dark:text-rose-300",
] as const;

const noopSubscribe = () => () => {};

export function useWorkflowSecondNow(live: boolean): number {
  return useSyncExternalStore(
    live ? secondTick.subscribe : noopSubscribe,
    secondTick.getSnapshot,
    secondTick.getSnapshot,
  );
}

function singleLine(text: string | null | undefined): string | null {
  if (!text) return null;
  const line = text.trim().replace(/\s+/g, " ");
  return line === "" ? null : line;
}

export function workflowStatusDotClass({
  run,
  hasOpenQuestion,
  latestStepFailed,
}: {
  readonly run: Pick<WorkflowRun, "status" | "endedAt">;
  readonly hasOpenQuestion: boolean;
  readonly latestStepFailed: boolean;
}): string {
  if (hasOpenQuestion) return "bg-info";
  if (run.endedAt !== null && run.status === "completed") return "";
  if (run.status === "paused" || run.status === "stopped" || latestStepFailed) {
    return "bg-destructive";
  }
  if (run.endedAt !== null) {
    return "bg-muted-foreground";
  }
  return "bg-info";
}

export function WorkflowMark({
  name,
  dotClass,
}: {
  readonly name: string;
  readonly dotClass?: string | undefined;
}) {
  const chip = workflowChip(name);
  return (
    <span className="relative inline-flex shrink-0">
      <span
        aria-hidden
        className={cn(
          "grid size-5 place-items-center rounded-sm text-4xs leading-none font-bold",
          CHIP_TONES[chip.tone],
        )}
      >
        {chip.letters}
      </span>
      {dotClass ? (
        <span
          aria-hidden
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background",
            dotClass,
          )}
        />
      ) : null}
    </span>
  );
}

export function ThreadWorkflowTimelineCard({
  item,
}: {
  readonly item: ThreadWorkflowTimelineItem;
}) {
  const gt = useGT();
  const m = useMessages();
  const ctx = use(TimelineRowCtx);
  const { run, openQuestion, latestStep, doneCount, totalCount, result } = item;
  const nowMs = useWorkflowSecondNow(run.endedAt === null);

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
    latestStepFailed: latestStep?.status === "failed",
  });

  const startMs = Date.parse(run.startedAt);
  const endMs = run.endedAt === null ? nowMs : Date.parse(run.endedAt);
  const elapsed =
    Number.isFinite(startMs) && Number.isFinite(endMs)
      ? formatDuration(Math.max(0, endMs - startMs), m)
      : null;

  const progress = totalCount > 0 ? `${doneCount}/${totalCount}` : null;
  const summaryLine =
    openQuestion !== null
      ? (singleLine(readWorkflowQuestion(openQuestion).title) ?? run.workflow)
      : run.endedAt === null && latestStep !== null
        ? (singleLine(latestStep.said) ??
          singleLine(latestStep.detail) ??
          `${latestStep.name}${progress ? ` · ${progress}` : ""}`)
        : (singleLine(workflowResultLines(result)[0]?.value) ??
          singleLine(latestStep?.said) ??
          singleLine(run.detail) ??
          `${run.workflow}${progress ? ` · ${progress}` : ""}`);

  const threadRef = ctx.threadRef;
  const canOpen = threadRef !== null;

  return (
    <button
      type="button"
      disabled={!canOpen}
      onClick={() => {
        if (!threadRef) return;
        useRightPanelStore
          .getState()
          .openWorkflowRun(
            threadRef,
            { environmentId: threadRef.environmentId, runId: run.runId, title: run.title },
            { placement: "alongside" },
          );
      }}
      className={cn(
        "group/wf-row flex w-full min-w-0 items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors",
        openQuestion !== null
          ? "border-warning/35 bg-warning-surface hover:bg-warning-surface/80"
          : run.status === "paused" || run.status === "stopped"
            ? "border-destructive/30 bg-card hover:bg-accent/50"
            : "border-border bg-card hover:bg-accent/50",
        !canOpen && "cursor-default opacity-80",
      )}
    >
      <WorkflowMark name={run.workflow} dotClass={dotClass} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium text-foreground">{run.title}</span>
        <span className="block truncate text-2xs text-muted-foreground">{summaryLine}</span>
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
        {canOpen ? (
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover/wf-row:text-foreground"
          />
        ) : null}
      </span>
    </button>
  );
}
