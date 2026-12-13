import type { WorkflowSummary } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** A client asked to start a workflow the server will not accept. */
export class WorkflowLaunchRejectedError extends Schema.TaggedError<WorkflowLaunchRejectedError>()(
  "WorkflowLaunchRejectedError",
  { message: Schema.String },
) {}

/** One key per turn, so a retry of that turn starts the same workflow run. */
export const workflowLaunchIdempotencyKey = (threadId: string, runId: string): string =>
  `t3-thread-${threadId}-run-${runId}`;

const OPEN = "<workflow_launch_request>";
const CLOSE = "</workflow_launch_request>";
const SCHEMA_LIMIT = 12_000;

const escapeLaunchTag = (text: string): string =>
  text.replace(/<\/?workflow_launch_request>/giu, (tag) =>
    tag.replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
  );

const schemaText = (payloadSchema: Schema.Json | undefined): string => {
  if (payloadSchema === undefined) {
    return "This server could not describe the payload schema. Ask what the workflow needs before starting it.";
  }
  const json = JSON.stringify(payloadSchema);
  if (json.length <= SCHEMA_LIMIT) return json;
  return `${json.slice(0, SCHEMA_LIMIT)}\n… payload schema truncated`;
};

/**
 * The block a turn carries when the person turned Workflow mode on for one workflow.
 * Dynamic text cannot close the block early.
 */
export const renderWorkflowLaunchContext = (input: {
  readonly workflow: string;
  readonly payloadSchema?: Schema.Json | undefined;
  readonly idempotencyKey: string;
  readonly threadId: string;
  readonly cwd: string;
}): string => {
  const body = [
    `Workflow mode is on for ${JSON.stringify(input.workflow)}. You are the controller for this conversation.`,
    `Workspace cwd: ${input.cwd}`,
    `Thread: ${input.threadId}`,
    `Idempotency key, use this exact value if you start: ${input.idempotencyKey}`,
    "Payload schema, as JSON Schema:",
    schemaText(input.payloadSchema),
    "You may research this workspace read-only, judge whether the work is simple or complex, and ask the user one short clarifying question.",
    "Call start only once the plan is clear and the user wants the work to begin. A turn that only discusses, clarifies, or asks about progress answers normally and does not call start.",
    "When the schema has directPlan, planTier, complexityReason, researchFindings, keyFiles, or needCrossPlan, fill them in. directPlan is the plan. planTier is simple or complex. Do not put a model, instance, or agent id in input.",
    "If a required field is missing and you cannot tell it from the conversation or the workspace, ask. Do not guess, and do not do the workflow's work yourself.",
    "If <thread_workflow_context> shows this workflow already has a run in progress, answer from that snapshot and do not start another.",
    'When you start, call t3_workflow once: { action: "start", workflow, input, idempotencyKey }. Use the idempotency key above. If t3_workflow is not listed, load it with tool_search or ToolSearch, or call it through tool_call.',
    "The server ends this turn as soon as that start succeeds. Do not write a closing reply. If the turn continues anyway, reply briefly with the run id.",
  ].join("\n");
  return `${OPEN}\n${escapeLaunchTag(body)}\n${CLOSE}`;
};

/**
 * The launch the server keeps. The client's payload schema and idempotency key are not read;
 * the schema comes from the registered workflow.
 */
export const authoritativeWorkflowLaunch = (
  workflow: string,
  summaries: ReadonlyArray<Pick<WorkflowSummary, "name" | "payloadSchema">>,
): Effect.Effect<
  { readonly workflow: string; readonly payloadSchema?: Schema.Json },
  WorkflowLaunchRejectedError
> => {
  const summary = summaries.find((candidate) => candidate.name === workflow);
  if (summary === undefined) {
    return Effect.fail(
      new WorkflowLaunchRejectedError({
        message: `This machine no longer has a workflow named "${workflow}".`,
      }),
    );
  }
  return Effect.succeed({
    workflow: summary.name,
    ...(summary.payloadSchema === undefined ? {} : { payloadSchema: summary.payloadSchema }),
  });
};
