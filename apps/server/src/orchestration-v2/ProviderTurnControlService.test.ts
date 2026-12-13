import { assert, it } from "@effect/vitest";
import {
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";

const threadId = ThreadId.make("thread:workflow-launch-complete");
const runId = RunId.make("run:workflow-launch-complete");
const providerSessionId = ProviderSessionId.make("provider-session:workflow-launch-complete");
const providerThreadId = ProviderThreadId.make("provider-thread:workflow-launch-complete");
const providerTurnId = ProviderTurnId.make("provider-turn:workflow-launch-complete");

const tool = (status: string, toolName: string | null = "t3_workflow", input: unknown = null) => ({
  type: "dynamic_tool" as const,
  runId,
  status,
  toolName,
  input,
});

const interruptInput = {
  threadId,
  providerSessionId,
  providerThreadId,
  providerTurnId,
  softComplete: { runId, reason: "workflow_launch_complete" as const },
};

const serviceLayer = (input: {
  readonly turnStatus?: "running" | "completed";
  readonly runStatus?: "running" | "completed";
  readonly stopRequested?: boolean;
  readonly tools: Effect.Effect<ReadonlyArray<ReturnType<typeof tool>>>;
  readonly stream?: Stream.Stream<unknown>;
  readonly interruptTurn: (request: {
    readonly requestRuntimeRestart?: boolean;
  }) => Effect.Effect<void>;
  readonly session?: "live" | "missing";
}) =>
  ProviderTurnControlService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(EventSink.EventSinkV2, {
          latestSequence: () => Effect.succeed(1),
          stream: () => input.stream ?? Stream.empty,
        } as unknown as EventSink.EventSinkV2["Service"]),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getProviderControlContext: () =>
            Effect.succeed({
              providerThread: { id: providerThreadId, providerSessionId },
              providerTurn: {
                id: providerTurnId,
                status: input.turnStatus ?? "running",
                providerThreadId,
                runAttemptId: null,
              },
              attempt: { status: input.turnStatus ?? "running" },
              message: undefined,
              run: undefined,
            } as never),
          getRun: () =>
            Effect.succeed({ id: runId, status: input.runStatus ?? "running" } as never),
          hasRunInterruptRequest: () => Effect.succeed(input.stopRequested === true),
          getThreadRecords: () =>
            input.tools.pipe(Effect.map((turnItems) => ({ turnItems }) as never)),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
          get: () =>
            input.session === "missing"
              ? Effect.succeedNone
              : Effect.succeedSome({ interruptTurn: input.interruptTurn } as never),
        } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
        McpAppModelContext.layerEmpty,
      ),
    ),
  );

const runInterrupt = (
  layer: Layer.Layer<ProviderTurnControlService.ProviderTurnControlServiceV2>,
) =>
  Effect.gen(function* () {
    const service = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
    yield* service.interrupt(interruptInput);
  }).pipe(Effect.provide(layer));

const assertSoftInterrupt = (
  requests: ReadonlyArray<{ readonly requestRuntimeRestart?: boolean }>,
) => {
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.requestRuntimeRestart, undefined);
  assert.isFalse(requests[0] !== undefined && "requestRuntimeRestart" in requests[0]);
};

it.effect("interrupts a settled workflow start without restarting the provider runtime", () =>
  Effect.gen(function* () {
    const requests = yield* Ref.make<ReadonlyArray<{ readonly requestRuntimeRestart?: boolean }>>(
      [],
    );
    yield* runInterrupt(
      serviceLayer({
        tools: Effect.succeed([tool("completed")]),
        stream: Stream.fromEffect(
          Effect.die(new Error("a settled workflow tool does not need a wait")),
        ),
        interruptTurn: (request) => Ref.update(requests, (current) => [...current, request]),
      }),
    );
    assertSoftInterrupt(yield* Ref.get(requests));
  }),
);

it.effect("waits until an open workflow tool settles before interrupting", () =>
  Effect.gen(function* () {
    const status = yield* Ref.make("pending");
    const requests = yield* Ref.make<ReadonlyArray<{ readonly requestRuntimeRestart?: boolean }>>(
      [],
    );
    yield* runInterrupt(
      serviceLayer({
        tools: Ref.get(status).pipe(Effect.map((current) => [tool(current)])),
        stream: Stream.fromEffect(
          Ref.set(status, "completed").pipe(
            Effect.as({ event: { type: "turn-item.updated" } } as never),
          ),
        ),
        interruptTurn: (request) =>
          Ref.get(status).pipe(
            Effect.flatMap((current) =>
              current === "completed"
                ? Ref.update(requests, (seen) => [...seen, request])
                : Effect.die("interrupted before the workflow tool settled"),
            ),
          ),
      }),
    );
    assertSoftInterrupt(yield* Ref.get(requests));
  }),
);

it.effect("does not interrupt when the user already stopped the run", () =>
  runInterrupt(
    serviceLayer({
      stopRequested: true,
      tools: Effect.die("stop wins before the tool barrier"),
      interruptTurn: () => Effect.die("user Stop owns the interruption"),
    }),
  ),
);

it.effect("does not interrupt when the run or the provider turn is no longer running", () =>
  Effect.gen(function* () {
    const interruptTurn = () => Effect.die("a finished turn is left alone");
    yield* runInterrupt(
      serviceLayer({
        runStatus: "completed",
        tools: Effect.succeed([tool("completed")]),
        interruptTurn,
      }),
    );
    yield* runInterrupt(
      serviceLayer({
        turnStatus: "completed",
        tools: Effect.succeed([tool("completed")]),
        interruptTurn,
      }),
    );
  }),
);

it.effect("treats a tool_call wrapper aimed at t3_workflow as the start", () =>
  Effect.gen(function* () {
    const requests = yield* Ref.make<ReadonlyArray<{ readonly requestRuntimeRestart?: boolean }>>(
      [],
    );
    yield* runInterrupt(
      serviceLayer({
        tools: Effect.succeed([
          tool("completed", "tool_call", { name: "t3_workflow", arguments: { action: "start" } }),
        ]),
        stream: Stream.fromEffect(
          Effect.die(new Error("a settled workflow tool does not need a wait")),
        ),
        interruptTurn: (request) => Ref.update(requests, (current) => [...current, request]),
      }),
    );
    assertSoftInterrupt(yield* Ref.get(requests));
  }),
);

it.effect("does not treat another tool_call as the workflow start", () =>
  Effect.gen(function* () {
    const requests = yield* Ref.make<ReadonlyArray<{ readonly requestRuntimeRestart?: boolean }>>(
      [],
    );
    const fiber = yield* runInterrupt(
      serviceLayer({
        tools: Effect.succeed([tool("completed", "tool_call", { name: "delegate_task" })]),
        stream: Stream.never,
        interruptTurn: (request) => Ref.update(requests, (current) => [...current, request]),
      }),
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.millis(200));
    assert.equal((yield* Ref.get(requests)).length, 0);
    yield* TestClock.adjust(Duration.millis(100));
    yield* Fiber.join(fiber);
    assertSoftInterrupt(yield* Ref.get(requests));
  }),
);

it.effect("does not hold the turn open for an unrelated tool", () =>
  Effect.gen(function* () {
    const requests = yield* Ref.make<ReadonlyArray<{ readonly requestRuntimeRestart?: boolean }>>(
      [],
    );
    const fiber = yield* runInterrupt(
      serviceLayer({
        tools: Effect.succeed([tool("running", "read_file")]),
        stream: Stream.never,
        interruptTurn: (request) => Ref.update(requests, (current) => [...current, request]),
      }),
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.millis(200));
    assert.equal((yield* Ref.get(requests)).length, 0);
    yield* TestClock.adjust(Duration.millis(100));
    yield* Fiber.join(fiber);
    assertSoftInterrupt(yield* Ref.get(requests));
  }),
);

it.effect("does not interrupt when the provider session is already gone", () =>
  runInterrupt(
    serviceLayer({
      session: "missing",
      tools: Effect.succeed([tool("completed")]),
      interruptTurn: () => Effect.die("a missing session is left to the launch prompt"),
    }),
  ),
);

it.effect("waits briefly when the provider has not emitted the workflow tool", () =>
  Effect.gen(function* () {
    const requests = yield* Ref.make<ReadonlyArray<{ readonly requestRuntimeRestart?: boolean }>>(
      [],
    );
    const fiber = yield* runInterrupt(
      serviceLayer({
        tools: Effect.succeed([]),
        stream: Stream.never,
        interruptTurn: (request) => Ref.update(requests, (current) => [...current, request]),
      }),
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust(Duration.millis(200));
    assert.equal((yield* Ref.get(requests)).length, 0);
    yield* TestClock.adjust(Duration.millis(100));
    yield* Fiber.join(fiber);
    assertSoftInterrupt(yield* Ref.get(requests));
  }),
);
