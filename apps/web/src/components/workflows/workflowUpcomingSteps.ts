import type { WorkflowQuestion, WorkflowRun, WorkflowStep } from "@t3tools/contracts";
import { workflowResultLines } from "@t3tools/client-runtime/workflows";

export interface UpcomingWorkflowStep {
  readonly key: string;
  readonly name: string;
  readonly generic?: boolean;
}

const GENERIC_UPCOMING: UpcomingWorkflowStep = { key: "future:next", name: "", generic: true };
const MAX_UPCOMING = 4;
const SUMMARY_LINES = 3;
const SAID_LIMIT = 300;

const isCommander = (name: string) => name === "commander" || name.startsWith("commander-");
const isPlan = (name: string) =>
  name.startsWith("plan") || name.startsWith("replan") || name.startsWith("approve-plan");
const isImplement = (name: string) => name.startsWith("implement");
const isReview = (name: string) => name.startsWith("review");

function takeUpcoming(
  names: ReadonlyArray<string>,
  existing: ReadonlySet<string>,
  allowExisting?: ReadonlySet<string>,
): ReadonlyArray<UpcomingWorkflowStep> {
  const seen = new Set<string>();
  const upcoming: UpcomingWorkflowStep[] = [];
  for (const name of names) {
    if (name === "" || seen.has(name)) continue;
    if (existing.has(name) && allowExisting?.has(name) !== true) continue;
    seen.add(name);
    upcoming.push({ key: `future:${name}`, name });
    if (upcoming.length === MAX_UPCOMING) break;
  }
  return upcoming;
}

function readNames(value: unknown): ReadonlyArray<string> | null {
  if (!Array.isArray(value)) return null;
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      if (entry !== "") names.push(entry);
      continue;
    }
    if (entry !== null && typeof entry === "object" && "name" in entry) {
      const name = entry.name;
      if (typeof name === "string" && name !== "") names.push(name);
    }
  }
  return names;
}

function readIds(value: unknown): ReadonlyArray<string> | null {
  if (!Array.isArray(value)) return null;
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      if (entry !== "") ids.push(entry);
      continue;
    }
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = record.agentId ?? record.id ?? record.name;
    if (typeof id === "string" && id !== "") ids.push(id);
  }
  return ids;
}

function isDirectPlan(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "object";
}

function namesFromResult(result: WorkflowStep["result"]): ReadonlyArray<string> {
  if (result === null || typeof result !== "object" || Array.isArray(result)) return [];
  const record = result as Record<string, unknown>;
  if ("nextSteps" in record || "upcomingSteps" in record) {
    return readNames(record.nextSteps) ?? readNames(record.upcomingSteps) ?? [];
  }
  const orchestrated =
    "selectedPlannerIds" in record ||
    "directPlan" in record ||
    "coderAssignments" in record ||
    "selectedReviewerIds" in record;
  if (!orchestrated) return [];
  const names: string[] = [];
  const planners = readIds(record.selectedPlannerIds);
  const direct = "directPlan" in record && isDirectPlan(record.directPlan);
  const coders = readIds(record.coderAssignments);
  const reviewers = readIds(record.selectedReviewerIds);
  if (!direct && planners !== null && planners.length > 0) {
    names.push("plan", "approve-plan");
  }
  if (coders !== null && coders.length === 1) names.push("implement");
  else if (coders !== null && coders.length > 1) {
    for (const [index, agentId] of coders.entries()) {
      names.push(`implement-${index + 1}-${agentId}`);
    }
  }
  if (reviewers !== null && reviewers.length > 0) names.push("review");
  return names;
}

function namesFromPhase(steps: ReadonlyArray<Pick<WorkflowStep, "name">>): ReadonlyArray<string> {
  if (steps.length === 0) return [];
  const names = steps.map((step) => step.name);
  const latest = names[names.length - 1] ?? "";
  const has = (match: (name: string) => boolean) => names.some(match);
  if (latest.startsWith("fix")) return ["review"];
  if (has(isImplement) && !has(isReview)) return ["review"];
  if (has(isPlan) && !has(isImplement)) return ["implement", "review"];
  if (has(isCommander) && !has(isPlan) && !has(isImplement) && !has(isReview)) {
    return ["plan", "implement", "review"];
  }
  return [];
}

function namesFromWorkflow(workflow: string): ReadonlyArray<string> {
  if (workflow === "commander" || workflow.startsWith("commander-")) {
    return ["plan", "implement", "review"];
  }
  return [];
}

/** Later steps a run that is still open has not reached. A finished run has none. */
export function inferUpcomingWorkflowSteps(input: {
  readonly run: Pick<WorkflowRun, "endedAt" | "workflow" | "status">;
  readonly steps: ReadonlyArray<Pick<WorkflowStep, "name" | "status" | "result">>;
  readonly questions: ReadonlyArray<Pick<WorkflowQuestion, "name">>;
}): ReadonlyArray<UpcomingWorkflowStep> {
  if (input.run.endedAt !== null) return [];
  const existing = new Set([
    ...input.steps.map((step) => step.name),
    ...input.questions.map((question) => question.name),
  ]);
  for (const step of input.steps.slice().reverse()) {
    if (step.status !== "completed" && step.status !== "running") continue;
    const upcoming = takeUpcoming(namesFromResult(step.result), existing);
    if (upcoming.length > 0) return upcoming;
  }
  const latestName = input.steps[input.steps.length - 1]?.name ?? "";
  const phaseNames = namesFromPhase(input.steps);
  // A fix after review starts another review, so the review that already ran does not hide it.
  const fromPhase = latestName.startsWith("fix")
    ? takeUpcoming(phaseNames, existing, new Set(["review"]))
    : takeUpcoming(phaseNames, existing);
  if (fromPhase.length > 0) return fromPhase;
  if (input.steps.length === 0) {
    const seeded = takeUpcoming(namesFromWorkflow(input.run.workflow), existing);
    if (seeded.length > 0) return seeded;
  }
  return [GENERIC_UPCOMING];
}

function interventionSummary(
  run: Pick<WorkflowRun, "status" | "detail" | "result">,
  steps: ReadonlyArray<Pick<WorkflowStep, "kind" | "status" | "detail" | "said">>,
): string {
  if (run.status === "paused") {
    const failed = steps
      .slice()
      .reverse()
      .find((step) => step.status === "failed");
    const paused = failed?.detail?.trim() || run.detail?.trim() || "";
    if (paused !== "") return paused;
  }
  const lines = workflowResultLines(run.result)
    .slice(0, SUMMARY_LINES)
    .map((line) => (line.label === null ? line.value : `${line.label}: ${line.value}`))
    .filter((line) => line.trim() !== "");
  if (lines.length > 0) return lines.join("\n");
  const said = steps
    .slice()
    .reverse()
    .find((step) => step.kind === "agent" && step.status === "completed" && step.said?.trim())
    ?.said?.trim();
  if (said !== undefined && said !== "") {
    return said.length > SAID_LIMIT ? `${said.slice(0, SAID_LIMIT)}…` : said;
  }
  return run.detail?.trim() ?? "";
}

/** English on purpose: this text is handed to the session's agent, not shown as UI copy. */
export function buildWorkflowInterventionPrompt(input: {
  readonly run: Pick<WorkflowRun, "runId" | "workflow" | "title" | "status" | "detail" | "result">;
  readonly steps: ReadonlyArray<Pick<WorkflowStep, "kind" | "status" | "detail" | "said">>;
}): string {
  const summary = interventionSummary(input.run, input.steps);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- agent prompt stays English
  return `A workflow run needs you to take over.

Run: ${input.run.runId}
Workflow: ${input.run.workflow}
Title: ${input.run.title}
Status: ${input.run.status}${summary === "" ? "" : `\n\nSummary:\n${summary}`}

Continue from this state and resolve what is left.`;
}
