import { CommandId, OrchestratorMcpFailure, type ThreadId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import type * as WorkflowStore from "../../../workflows/WorkflowStore.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import type { Caller } from "../../threadAccess.ts";
import { WORKFLOW_READ_ACTIONS, WorkflowToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(invalid(`This action needs \`${name}\`.`))
    : Effect.succeed(value);
const refused = (error: Workflows.WorkflowError) => invalid(error.message);
const isRead = (action: string): action is (typeof WORKFLOW_READ_ACTIONS)[number] =>
  (WORKFLOW_READ_ACTIONS as ReadonlyArray<string>).includes(action);

const workflowsOffForThread = Effect.fn("WorkflowHandlers.workflowsOffForThread")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread !== undefined && scope.workflows !== true) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Workflows are turned off on this server.",
    });
  }
  return scope;
});

const threadSubject = (threadId: string, title: string): WorkflowStore.ReferenceInput => ({
  kind: "thread",
  key: threadId,
  address: { threadId },
  title,
  url: null,
});

const titleOf = Effect.fn("WorkflowHandlers.threadTitle")(function* (threadId: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(threadId as ThreadId)
    .pipe(Effect.orElseSucceed(() => null));
  return shell?.title ?? "";
});

/** The subject a start keeps. A thread with no explicit subject is bound to itself. */
const subjectForStart = Effect.fn("WorkflowHandlers.subjectForStart")(function* (
  raw: string | undefined,
  scope: McpInvocationContext.McpInvocationScope,
) {
  if (scope.thread !== undefined && raw === undefined) {
    return threadSubject(scope.thread.threadId, yield* titleOf(scope.thread.threadId));
  }
  if (raw === undefined || raw === "none") return undefined;
  if (/^https?:\/\//u.test(raw)) {
    return { kind: "url", key: raw, address: raw, title: "", url: raw };
  }
  return threadSubject(raw, yield* titleOf(raw));
});

/**
 * One start from the turn that was asked to launch this workflow, below full access.
 * Every other write stays on `writesOwnerWork`. The parameter stays generic so it does not
 * narrow the tool's own input.
 */
const workflowStartGrant = Effect.fn("WorkflowHandlers.workflowStartGrant")(function* <
  P extends {
    readonly action: string;
    readonly workflow?: string | undefined;
    readonly idempotencyKey?: string | undefined;
    readonly subject?: string | undefined;
  },
>(input: P, caller: Caller) {
  if (input.action !== "start") return false;
  const thread = caller.scope.thread;
  if (thread === undefined || thread.subagent === true || caller.scope.workflows !== true) {
    return false;
  }
  if (caller.caller?.interactionMode !== "default") return false;
  if (input.subject !== undefined && input.subject !== thread.threadId) return false;
  const records = yield* caller.threads
    .getThreadRecords(thread.threadId, ["runs"])
    .pipe(Effect.option);
  if (records._tag === "None") return false;
  return records.value.runs.some((run) => {
    const launch = run.workflowLaunch;
    return (
      run.status === "running" &&
      launch !== undefined &&
      launch.workflow === input.workflow &&
      launch.idempotencyKey === input.idempotencyKey
    );
  });
});

const recordWorkflowLaunchCompletion = Effect.fn("WorkflowHandlers.recordWorkflowLaunchCompletion")(
  function* (input: {
    readonly scope: McpInvocationContext.McpInvocationScope;
    readonly name: string;
    readonly idempotencyKey: string;
    readonly workflowRunId: string;
    readonly subject: string | undefined;
  }) {
    const thread = input.scope.thread;
    if (thread === undefined || thread.subagent === true) return;
    if (input.subject !== undefined && input.subject !== thread.threadId) return;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const records = yield* threads.getThreadRecords(thread.threadId, ["runs"]);
    const run = records.runs.find((candidate) => {
      const launch = candidate.workflowLaunch;
      return (
        candidate.status === "running" &&
        launch !== undefined &&
        launch.workflow === input.name &&
        (launch.idempotencyKey === undefined || launch.idempotencyKey === input.idempotencyKey) &&
        candidate.workflowLaunchCompleted === undefined
      );
    });
    if (run === undefined) return;
    yield* threads.dispatch({
      type: "run.workflow-launch.complete",
      commandId: CommandId.make(
        `command:workflow-launch-complete:${run.id}:${input.workflowRunId}`,
      ),
      threadId: thread.threadId,
      runId: run.id,
      workflow: input.name,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
    });
  },
);

export const layer = McpToolAccess.toLayer(WorkflowToolkit, {
  t3_workflow: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        yield* workflowsOffForThread();
        const workflows = yield* Workflows.Workflows;
        if (input.action === "questions") {
          const questions = yield* workflows.questions.pipe(Effect.mapError(refused));
          return {
            questions:
              input.kind === undefined
                ? questions
                : questions.filter((question) => question.kind === input.kind),
          };
        }
        if (input.action === "store") {
          return {
            entries: yield* workflows.stored(input.key ?? "").pipe(Effect.mapError(refused)),
          };
        }
        if (input.action === "list") {
          const paged = input.limit !== undefined || input.before !== undefined;
          const limit = input.limit ?? 500;
          const runs = yield* workflows
            .list({
              ...(input.status === undefined ? {} : { status: input.status }),
              ...(input.tag === undefined ? {} : { tag: input.tag }),
              ...(input.subject === undefined ? {} : { subject: input.subject }),
              // One more than asked, to tell whether more follow.
              ...(paged ? { limit: limit + 1 } : {}),
              ...(input.before === undefined ? {} : { before: input.before }),
            })
            .pipe(Effect.mapError(refused));
          return paged ? { runs: runs.slice(0, limit), more: runs.length > limit } : { runs };
        }
        const runId = yield* required(input.runId, "runId");
        return yield* workflows.get(runId).pipe(Effect.mapError(refused));
      }),
    ),
    McpToolAccess.writesOwnerWorkOrGranted(
      "start or change workflow runs, or read hook paths",
      (input) =>
        Effect.gen(function* () {
          const scope = yield* workflowsOffForThread();
          const workflows = yield* Workflows.Workflows;
          // A hook's path holds its secret, and posting to it starts a run.
          if (input.action === "hooks") {
            return { hooks: yield* workflows.hooks.pipe(Effect.mapError(refused)) };
          }
          if (input.action === "start") {
            const name = yield* required(input.workflow, "workflow");
            const idempotencyKey = yield* required(input.idempotencyKey, "idempotencyKey");
            const subject = yield* subjectForStart(input.subject, scope);
            const { runId: workflowRunId } = yield* workflows
              .start(name, input.input === undefined ? {} : input.input, {
                idempotencyKey,
                ...(subject === undefined ? {} : { subject }),
              })
              .pipe(Effect.mapError(refused));
            yield* recordWorkflowLaunchCompletion({
              scope,
              name,
              idempotencyKey,
              workflowRunId,
              subject: input.subject,
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("workflow launch completion was not recorded", {
                  threadId: scope.thread?.threadId,
                  cause,
                }),
              ),
            );
            return yield* workflows.get(workflowRunId).pipe(Effect.mapError(refused));
          }
          if (input.action === "signal") {
            const value = yield* required(input.value, "value");
            const byRun = input.runId !== undefined || input.wait !== undefined;
            const byChannel = input.workflow !== undefined || input.channel !== undefined;
            if (byRun && byChannel) {
              return yield* invalid(
                "Address a signal with `runId` and `wait`, or with `workflow` and `channel`, not both.",
              );
            }
            const address =
              input.runId !== undefined && input.wait !== undefined
                ? { runId: input.runId, wait: input.wait }
                : input.workflow !== undefined && input.channel !== undefined
                  ? { workflow: input.workflow, channel: input.channel }
                  : undefined;
            if (address === undefined) {
              return yield* invalid(
                "Address a signal with `runId` and `wait`, or `workflow` and `channel`.",
              );
            }
            const random = yield* SecureRandom.SecureRandom;
            const id = input.signalId ?? (yield* random.uuidV4());
            const answeredBy =
              scope.thread !== undefined ? `thread ${scope.thread.threadId}` : scope.client?.label;
            const delivery = yield* workflows
              .signal(address, value, { id, ...(answeredBy === undefined ? {} : { answeredBy }) })
              .pipe(Effect.mapError(refused));
            // Older CLIs read only `delivered` and `buffered`.
            return delivery === "already_delivered"
              ? { delivery: "delivered", alreadyDelivered: true }
              : { delivery };
          }
          if (input.action === "withdraw") {
            const runId = yield* required(input.runId, "runId");
            const wait = yield* required(input.wait, "wait");
            const by =
              scope.thread !== undefined
                ? `thread ${scope.thread.threadId}`
                : (scope.client?.label ?? "a person");
            const withdrawal = yield* workflows
              .withdraw(runId, wait, { by, reason: input.reason })
              .pipe(Effect.mapError(refused));
            return { withdrawal, ...(yield* workflows.get(runId).pipe(Effect.mapError(refused))) };
          }
          if (input.action === "store_set" || input.action === "store_delete") {
            const key = yield* required(input.key, "key");
            const value =
              input.action === "store_set" ? yield* required(input.value, "value") : undefined;
            yield* (
              value === undefined ? workflows.storeDelete(key) : workflows.storeSet(key, value)
            ).pipe(Effect.mapError(refused));
            return { entries: yield* workflows.stored(key).pipe(Effect.mapError(refused)) };
          }
          const runId = yield* required(input.runId, "runId");
          yield* (
            input.action === "resume"
              ? workflows.resume(runId)
              : workflows.cancel(runId, input.reason)
          ).pipe(Effect.mapError(refused));
          return yield* workflows.get(runId).pipe(Effect.mapError(refused));
        }),
      workflowStartGrant,
    ),
  ),
});
