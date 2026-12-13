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
    `Start the durable workflow ${JSON.stringify(input.workflow)} for this turn.`,
    `Workspace cwd: ${input.cwd}`,
    `Thread: ${input.threadId}`,
    `Idempotency key, use this exact value: ${input.idempotencyKey}`,
    "Payload schema, as JSON Schema:",
    schemaText(input.payloadSchema),
    "Build input as JSON from this user message and the earlier conversation in this thread so it matches the payload schema.",
    "If <thread_workflow_context> shows this workflow already has a run in progress, and this message only asks about progress or an approval card, answer directly and do not start another run.",
    'When a start is needed, call t3_workflow once: { action: "start", workflow, input, idempotencyKey }. Use the idempotency key above. If t3_workflow is not listed, load it with tool_search or ToolSearch, or call it through tool_call.',
    "If a required field is missing and you cannot tell it from the conversation or the workspace, ask one short question. Do not guess, and do not do the workflow's work yourself.",
    "The server binds this thread as the run's subject. After the start, reply briefly with the run id and the important inputs.",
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
