import { secondTick } from "@t3tools/client-runtime/clock";
import {
  workflowChip,
  workflowResultLines,
  workflowRunState,
  workflowSaidStart,
  type ThreadWorkflowAskCard,
  type ThreadWorkflowStepMilestone,
  type ThreadWorkflowTimelineItem,
} from "@t3tools/client-runtime/workflows";
import { EnvironmentId, ThreadId, type WorkflowRun } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import { use, useState, useSyncExternalStore, type ReactNode } from "react";

import { openLinkedThreadRead } from "~/lib/sideChatPane";

import { cn } from "~/lib/utils";
import { formatShortTimestamp } from "~/timestampFormat";

import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { WorkflowAskForm } from "../workflows/WorkflowAskForm";
import { useWorkflowThreadOpen } from "../workflows/useWorkflowThreadOpen";
import { TimelineRowCtx } from "./timelineRowContext";

const SAID_LIMIT = 600;
const CHIP_TONES = [
  "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "bg-rose-500/15 text-rose-700 dark:text-rose-300",
] as const;
const STEP_TAG = {
  plan: msg({ context: "workflow step kind" })`Plan`,
  review: msg({ context: "workflow step kind" })`Review`,
  implement: msg({ context: "workflow step kind" })`Implement`,
} as const;

const noopSubscribe = () => () => {};

function useSecondNow(live: boolean): number {
  return useSyncExternalStore(
    live ? secondTick.subscribe : noopSubscribe,
    secondTick.getSnapshot,
    secondTick.getSnapshot,
  );
}

export function ThreadWorkflowTimelineCard({
  item,
}: {
  readonly item: ThreadWorkflowTimelineItem;
}) {
  switch (item.cardKind) {
    case "run-started":
      return <RunStartedCard run={item.run} />;
    case "step-milestone":
      return <StepCard item={item} />;
    case "ask":
      return <AskCard item={item} />;
    case "run-paused":
      return <PausedCard run={item.run} />;
    case "run-ended":
      return <EndedCard run={item.run} result={item.result} />;
  }
}

function CardShell({
  tone = "plain",
  children,
}: {
  readonly tone?: "plain" | "ask" | "failed";
  readonly children: ReactNode;
}) {
  return (
    <section
      className={cn(
        "min-w-0 rounded-xl border px-3 py-2.5",
        tone === "ask" && "border-warning/30 bg-warning-surface",
        tone === "failed" && "border-destructive/30",
        tone === "plain" && "border-border bg-card",
      )}
    >
      {children}
    </section>
  );
}

function WorkflowMark({ name }: { readonly name: string }) {
  const chip = workflowChip(name);
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-sm text-4xs leading-none font-bold",
        CHIP_TONES[chip.tone],
      )}
    >
      {chip.letters}
    </span>
  );
}

function OpenPanelButton({ run }: { readonly run: WorkflowRun }) {
  const ctx = use(TimelineRowCtx);
  if (ctx.onOpenWorkflowRun === null) return null;
  return (
    <Button size="xs" variant="ghost" onClick={() => ctx.onOpenWorkflowRun?.(run.runId, run.title)}>
      <T context="opens the workflow run in the side panel">Open panel</T>
    </Button>
  );
}

function useOpenWorkflowThread(
  thread: { readonly threadId: string; readonly environmentId: string | null } | null,
): (() => void) | undefined {
  const ctx = use(TimelineRowCtx);
  const navigate = useNavigate();
  const targetEnvironmentId =
    thread?.environmentId == null
      ? ctx.activeThreadEnvironmentId
      : EnvironmentId.make(thread.environmentId);
  const { open, label } = useWorkflowThreadOpen(ctx.activeThreadEnvironmentId, targetEnvironmentId);
  if (thread === null || open === "unavailable") return undefined;
  return () => {
    const threadId = ThreadId.make(thread.threadId);
    if (open === "linked") {
      openLinkedThreadRead({
        panelRef: ctx.threadRef,
        target: {
          viaEnvironmentId: ctx.activeThreadEnvironmentId,
          environmentId: targetEnvironmentId,
          threadId,
          label: label ?? targetEnvironmentId,
          title: null,
        },
        intent: "primary",
        navigate,
      });
      return;
    }
    ctx.onOpenThread(
      threadId,
      thread.environmentId == null ? undefined : EnvironmentId.make(thread.environmentId),
    );
  };
}

function TranscriptButton({
  thread,
}: {
  readonly thread: { readonly threadId: string; readonly environmentId: string | null };
}) {
  const openThread = useOpenWorkflowThread(thread);
  if (openThread === undefined) return null;
  return (
    <Button size="xs" variant="ghost" onClick={openThread}>
      <T>Open transcript</T>
    </Button>
  );
}

function RunStartedCard({ run }: { readonly run: WorkflowRun }) {
  const m = useMessages();
  const state = workflowRunState({ run, children: [], questions: [] }, m);
  const step = run.progress?.step;
  const done = run.progress?.done;
  return (
    <CardShell>
      <div className="flex min-w-0 items-start gap-2">
        <WorkflowMark name={run.workflow} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <h3 className="min-w-0 truncate text-sm font-semibold">{run.title}</h3>
            <span className="shrink-0 text-xs text-muted-foreground">{state.word}</span>
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {step === undefined || step === null
              ? run.workflow
              : done === undefined
                ? `${run.workflow} · ${step.name}`
                : m(msg`${{ workflow: run.workflow }} · ${{ step: step.name }} · ${{ done }} done`)}
          </p>
        </div>
        <OpenPanelButton run={run} />
      </div>
    </CardShell>
  );
}

function StepCard({ item }: { readonly item: ThreadWorkflowStepMilestone }) {
  const m = useMessages();
  const gt = useGT();
  const said = item.said;
  const preview = said === null ? null : workflowSaidStart(said, SAID_LIMIT);
  const [open, setOpen] = useState(false);
  const shown = said === null ? null : open || preview === null ? said : preview;
  return (
    <CardShell tone={item.status === "failed" ? "failed" : "plain"}>
      <div className="flex min-w-0 items-start gap-2">
        <WorkflowMark name={item.run.workflow} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h3 className="min-w-0 text-sm font-semibold break-words">{item.name}</h3>
            {item.tag === null ? null : (
              <span className="rounded bg-muted px-1 text-4xs font-medium tracking-wide text-muted-foreground uppercase">
                {m(STEP_TAG[item.tag])}
              </span>
            )}
            <span className="text-xs text-muted-foreground">
              {item.status === "running"
                ? gt({ context: "workflow step status" })`Working`
                : item.status === "failed"
                  ? gt({ context: "workflow step status" })`Failed`
                  : gt({ context: "workflow step status" })`Done`}
            </span>
          </div>
          {item.childRun === null ? null : (
            <p className="mt-0.5 text-xs text-muted-foreground">
              <T>
                Runs <Var>{item.childRun.title}</Var>
              </T>
            </p>
          )}
          {item.status === "failed" && item.detail ? (
            <p className="mt-1 text-sm break-words whitespace-pre-wrap">{item.detail}</p>
          ) : null}
          {shown === null ? null : (
            <ChatMarkdown text={shown} cwd={undefined} className="mt-1 text-sm" />
          )}
          {preview === null ? null : (
            <button
              type="button"
              className="mt-1 cursor-pointer text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setOpen((value) => !value)}
            >
              {open ? <T>Show less</T> : <T>Show more</T>}
            </button>
          )}
          {item.facts.length === 0 ? null : (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {item.facts.map((fact) => (
                <li
                  key={`${fact.label}:${fact.value}`}
                  className="rounded-md bg-muted px-1.5 py-0.5 text-xs"
                >
                  <span className="text-muted-foreground">{fact.label}</span> {fact.value}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {item.thread === null ? null : <TranscriptButton thread={item.thread} />}
          <OpenPanelButton run={item.run} />
        </div>
      </div>
    </CardShell>
  );
}

function AskCard({ item }: { readonly item: ThreadWorkflowAskCard }) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const question = item.question;
  const openQuestionThread = useOpenWorkflowThread(question?.thread ?? null);
  if (item.phase === "open" && question !== null) {
    return (
      <CardShell tone="ask">
        <p className="mb-1 text-xs font-medium text-warning-foreground">
          <T context="the workflow run waits on a person">Needs you</T>
        </p>
        <WorkflowAskForm
          environmentId={ctx.activeThreadEnvironmentId}
          question={question}
          {...(openQuestionThread === undefined
            ? {}
            : { onOpenThread: () => openQuestionThread() })}
        />
      </CardShell>
    );
  }
  const answer = item.answer;
  const withdrawal = item.withdrawal;
  const when = answer?.answeredAt ?? null;
  return (
    <CardShell>
      <div className="flex min-w-0 items-start gap-2">
        <WorkflowMark name={item.run.workflow} />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold break-words">{item.name}</h3>
          {item.phase === "answered" && answer !== null ? (
            <>
              <p className="mt-1 text-sm">
                {answer.answeredBy === null
                  ? gt`Chose ${{ choice: answer.choice }}`
                  : gt`${{ who: answer.answeredBy }} chose ${{ choice: answer.choice }}`}
              </p>
              {answer.reason === null ? null : (
                <p className="mt-1 text-sm break-words whitespace-pre-wrap">{answer.reason}</p>
              )}
            </>
          ) : item.phase === "withdrawn" && withdrawal !== null ? (
            <>
              <p className="mt-1 text-sm">{gt`${{ who: withdrawal.by }} withdrew the question`}</p>
              {withdrawal.reason === null ? null : (
                <p className="mt-1 text-sm break-words whitespace-pre-wrap">{withdrawal.reason}</p>
              )}
            </>
          ) : item.phase === "expired" ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {item.detail ?? <T>Nobody answered</T>}
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              {item.detail ?? <T>Submitted. Updating the decision.</T>}
            </p>
          )}
          {when === null ? null : (
            <p className="mt-1 text-xs text-muted-foreground">
              <time dateTime={when}>{formatShortTimestamp(when, ctx.timestampFormat)}</time>
            </p>
          )}
        </div>
      </div>
    </CardShell>
  );
}

function PausedCard({ run }: { readonly run: WorkflowRun }) {
  const gt = useGT();
  const m = useMessages();
  const resumes = run.resumesAt === null ? Number.NaN : Date.parse(run.resumesAt);
  const nowMs = useSecondNow(Number.isFinite(resumes));
  const next = run.retired
    ? gt`cannot go on until its workflow version is registered again`
    : !Number.isFinite(resumes)
      ? gt`waits for you to resume it`
      : resumes > nowMs
        ? gt`tries again by itself in ${{ duration: formatDuration(Math.max(1000, resumes - nowMs), m) }}`
        : gt`about to try again by itself`;
  return (
    <CardShell tone="failed">
      <div className="flex min-w-0 items-start gap-2">
        <WorkflowMark name={run.workflow} />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{gt({
            context: "a workflow run is paused",
          })`Paused`}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{run.title}</p>
          <p className="mt-1 text-sm">{next}</p>
          {run.detail === null ? null : (
            <p className="mt-1 text-sm break-words whitespace-pre-wrap">{run.detail}</p>
          )}
        </div>
        <OpenPanelButton run={run} />
      </div>
    </CardShell>
  );
}

function EndedCard({
  run,
  result,
}: {
  readonly run: WorkflowRun;
  readonly result: WorkflowRun["result"];
}) {
  const gt = useGT();
  const m = useMessages();
  const state = workflowRunState({ run, children: [], questions: [] }, m);
  const start = Date.parse(run.startedAt);
  const end = Date.parse(run.endedAt ?? run.updatedAt);
  const duration =
    Number.isFinite(start) && Number.isFinite(end)
      ? formatDuration(Math.max(0, end - start), m)
      : null;
  const lines = workflowResultLines(result);
  return (
    <CardShell>
      <div className="flex min-w-0 items-start gap-2">
        <WorkflowMark name={run.workflow} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <h3 className="min-w-0 truncate text-sm font-semibold">{run.title}</h3>
            <span className="shrink-0 text-xs text-muted-foreground">{state.word}</span>
          </div>
          {duration === null ? null : (
            <p className="text-xs text-muted-foreground">{gt`Ran for ${{ duration }}`}</p>
          )}
          {lines.length === 0 ? (
            run.detail === null ? null : (
              <p className="mt-1 text-sm break-words whitespace-pre-wrap">{run.detail}</p>
            )
          ) : (
            <div className="mt-1 space-y-1 text-sm">
              {lines.map((line) => (
                <p
                  key={`${line.label ?? ""}:${line.value}`}
                  className="break-words whitespace-pre-wrap"
                >
                  {line.label === null ? line.value : `${line.label}: ${line.value}`}
                </p>
              ))}
            </div>
          )}
        </div>
        <OpenPanelButton run={run} />
      </div>
    </CardShell>
  );
}
