import type { WorkflowQuestion, WorkflowRun, WorkflowStep } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

export interface UpcomingWorkflowStep {
  readonly key: string;
  readonly name: string;
  readonly generic?: boolean;
}

type WorkflowStepStage =
  | "approve"
  | "approve-plan"
  | "commander"
  | "fix"
  | "implement"
  | "plan"
  | "replan"
  | "review";

const GENERIC_UPCOMING: UpcomingWorkflowStep = { key: "future:next", name: "", generic: true };
const MAX_UPCOMING = 4;

function stageOf(name: string): WorkflowStepStage | null {
  if (name === "approve") return "approve";
  if (name === "commander" || name.startsWith("commander-")) return "commander";
  // Before `plan`: `approve-plan` is its own stage.
  if (name.startsWith("approve-plan")) return "approve-plan";
  if (name.startsWith("replan")) return "replan";
  if (name.startsWith("plan")) return "plan";
  if (name.startsWith("implement")) return "implement";
  if (name.startsWith("review")) return "review";
  if (name.startsWith("fix")) return "fix";
  return null;
}

const isCommander = (name: string) => stageOf(name) === "commander";
const isPlan = (name: string) => {
  const stage = stageOf(name);
  return stage === "plan" || stage === "replan" || stage === "approve-plan";
};
const isImplement = (name: string) => stageOf(name) === "implement";
const isReview = (name: string) => stageOf(name) === "review";

/** The first number after a stage prefix: `implement-2-beta` and `review-review-composer-1`. */
function stageIndex(name: string, stage: WorkflowStepStage): number | null {
  const prefixSegments = stage === "approve-plan" ? 2 : 1;
  for (const part of name.split(/[-_]/).slice(prefixSegments)) {
    if (/^\d+$/.test(part)) return Number(part);
  }
  return null;
}

/** A bare plan stage is satisfied by any planning step, including a replan or plan approval. */
const sameStage = (candidate: WorkflowStepStage, existing: WorkflowStepStage): boolean =>
  candidate === existing ||
  (candidate === "plan" && (existing === "replan" || existing === "approve-plan"));

/**
 * Whether a step the run has already reached satisfies a future step. Stage prefixes matter:
 * `implement-1-deepseek` already covers `implement`, and `review-review-composer-1` covers
 * `review`. A numbered future step only yields to one with the same number, so parallel coders
 * stay separate.
 */
function isSatisfied(
  candidate: string,
  existing: ReadonlyArray<string>,
  allowReview: boolean,
): boolean {
  const stage = stageOf(candidate);
  if (stage === null) return existing.includes(candidate);
  // A fix starts another review, so an earlier review does not hide it.
  if (allowReview && stage === "review") return false;
  if (candidate === stage) {
    return existing.some((name) => {
      const other = stageOf(name);
      return other !== null && sameStage(stage, other);
    });
  }
  const index = stageIndex(candidate, stage);
  return existing.some((name) => {
    if (name === candidate) return true;
    const other = stageOf(name);
    if (other === null || !sameStage(stage, other)) return false;
    return index === null || stageIndex(name, other) === index;
  });
}

function takeUpcoming(
  names: ReadonlyArray<string>,
  existing: ReadonlyArray<string>,
  allowReview: boolean,
): ReadonlyArray<UpcomingWorkflowStep> {
  const seen = new Set<string>();
  const upcoming: UpcomingWorkflowStep[] = [];
  for (const name of names) {
    if (name === "" || seen.has(name)) continue;
    if (isSatisfied(name, existing, allowReview)) continue;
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

function namesFromPhase(
  steps: ReadonlyArray<Pick<WorkflowStep, "name">>,
  questions: ReadonlyArray<{ readonly name: string }> = [],
): ReadonlyArray<string> {
  const names = [...steps.map((step) => step.name), ...questions.map((question) => question.name)];
  if (names.length === 0) return [];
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
  const existing = [
    ...input.steps.map((step) => step.name),
    ...input.questions.map((question) => question.name),
  ];
  const latestName = input.steps[input.steps.length - 1]?.name ?? "";
  // A fix starts another review, so the review that already ran does not hide it.
  const allowReview = latestName.startsWith("fix");
  for (const step of input.steps.slice().reverse()) {
    if (step.status !== "completed" && step.status !== "running") continue;
    const upcoming = takeUpcoming(namesFromResult(step.result), existing, allowReview);
    if (upcoming.length > 0) return upcoming;
  }
  const fromPhase = takeUpcoming(
    namesFromPhase(input.steps, input.questions),
    existing,
    allowReview,
  );
  if (fromPhase.length > 0) return fromPhase;
  if (input.steps.length === 0) {
    const seeded = takeUpcoming(namesFromWorkflow(input.run.workflow), existing, allowReview);
    if (seeded.length > 0) return seeded;
  }
  return [GENERIC_UPCOMING];
}

function stageLabel(stage: WorkflowStepStage, resolve: MessageResolver): string {
  switch (stage) {
    case "approve":
      return resolve(msg("Approval"));
    case "approve-plan":
      return resolve(msg("Plan approval"));
    case "commander":
      return resolve(msg("Triage"));
    case "fix":
      return resolve(msg("Fix"));
    case "implement":
      return resolve(msg("Implementation"));
    case "plan":
      return resolve(msg("Plan"));
    case "replan":
      return resolve(msg("Replan"));
    case "review":
      return resolve(msg("Code review"));
  }
}

/**
 * A step's name as a person reads it: short, localized, and without the model or agent suffix
 * that made it unique. A number stays when parallel steps of one stage need telling apart.
 */
export function workflowStepTitle(name: string, resolve: MessageResolver = m): string {
  const stage = stageOf(name);
  if (stage === null) return name;
  const label = stageLabel(stage, resolve);
  if (stage === "commander") return label;
  const index = stageIndex(name, stage);
  return index !== null && index > 0 ? `${label} ${index}` : label;
}
