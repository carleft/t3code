import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import WorkflowsMigration from "../persistence/Migrations/110_Workflows.ts";
import WorkflowRunSubjectMigration from "../persistence/Migrations/119_WorkflowRunSubject.ts";
import * as ThreadWorkflowContextService from "./ThreadWorkflowContextService.ts";

const THREAD = ThreadId.make("thread-1");
const OTHER_THREAD = ThreadId.make("thread-2");

const withContext = <A, E>(
  use: Effect.Effect<
    A,
    E,
    ThreadWorkflowContextService.ThreadWorkflowContext | SqlClient.SqlClient
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-thread-workflow-context-",
    });
    const database = NodeSqliteClient.layer({ filename: path.join(directory, "state.sqlite") });
    return yield* Effect.provide(
      use,
      ThreadWorkflowContextService.layer.pipe(
        Layer.provideMerge(
          Layer.effectDiscard(Effect.andThen(WorkflowsMigration, WorkflowRunSubjectMigration)),
        ),
        Layer.provideMerge(database),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const run = (
  runId: string,
  fields: {
    readonly thread?: string;
    readonly status?: string;
    readonly detail?: string | null;
    readonly result?: string | null;
    readonly startedAt?: string;
    readonly updatedAt?: string;
    readonly endedAt?: string | null;
  } = {},
) => {
  const sql = Effect.gen(function* () {
    const client = yield* SqlClient.SqlClient;
    yield* client`
      INSERT INTO workflow_runs (
        run_id, workflow, version, engine_tag, idempotency_key, title, status, detail, result_json,
        pauses, started_at, updated_at, ended_at, subject_kind, subject_key
      ) VALUES (
        ${runId}, 'release', 1, 'release@1', ${runId}, ${`Release ${runId}`},
        ${fields.status ?? "running"}, ${fields.detail ?? null}, ${fields.result ?? null},
        0, ${fields.startedAt ?? "2026-01-01T00:00:00.000Z"},
        ${fields.updatedAt ?? "2026-01-01T00:01:00.000Z"}, ${fields.endedAt ?? null},
        'thread', ${fields.thread ?? THREAD}
      )
    `;
  });
  return sql;
};

const step = (
  runId: string,
  name: string,
  fields: {
    readonly kind?: string;
    readonly status?: string;
    readonly detail?: string | null;
    readonly threadId?: string | null;
    readonly environmentId?: string | null;
    readonly said?: string | null;
    readonly result?: string | null;
    readonly startedAt?: string;
    readonly endedAt?: string | null;
  } = {},
) =>
  Effect.gen(function* () {
    const client = yield* SqlClient.SqlClient;
    yield* client`
      INSERT INTO workflow_steps (
        run_id, name, kind, status, attempts, detail, thread_id, environment_id, result_json, said,
        started_at, ended_at
      ) VALUES (
        ${runId}, ${name}, ${fields.kind ?? "agent"}, ${fields.status ?? "completed"}, 1,
        ${fields.detail ?? null}, ${fields.threadId ?? null}, ${fields.environmentId ?? null},
        ${fields.result ?? null}, ${fields.said ?? null},
        ${fields.startedAt ?? "2026-01-01T00:00:10.000Z"}, ${fields.endedAt ?? "2026-01-01T00:00:20.000Z"}
      )
    `;
  });

const wait = (
  runId: string,
  name: string,
  request: string | null,
  schema: string,
  openedAt = "2026-01-01T00:00:30.000Z",
) =>
  Effect.gen(function* () {
    const client = yield* SqlClient.SqlClient;
    yield* client`
      INSERT INTO workflow_waits (
        run_id, name, workflow, token, key, schema_json, request_json, opened_at
      ) VALUES (
        ${runId}, ${name}, 'release', ${`${runId}/${name}`}, NULL, ${schema}, ${request}, ${openedAt}
      )
    `;
  });

const build = (threadId: ThreadId = THREAD) =>
  Effect.flatMap(ThreadWorkflowContextService.ThreadWorkflowContext, (context) =>
    context.buildForThread(threadId),
  );

it.effect("a thread no run is about gets nothing, so its turns are unchanged", () =>
  withContext(
    Effect.gen(function* () {
      yield* run("run-1");
      assert.strictEqual(yield* build(OTHER_THREAD), "");
    }),
  ),
);

it.effect("a run's steps, their threads and its open question are told, within the bound", () =>
  withContext(
    Effect.gen(function* () {
      yield* run("run-1", { status: "waiting", detail: "approve" });
      yield* step("run-1", "plan", {
        said: "Plan: change ws.ts, then review.",
        threadId: "child-1",
      });
      yield* step("run-1", "build", { status: "failed", detail: "the dependency is down" });
      yield* wait(
        "run-1",
        "approve",
        JSON.stringify({
          title: "Ship it?",
          choices: ["Yes", "No"],
          choiceDetails: [{ value: "No", requireReason: true }],
          data: { body: "Diff is small." },
          links: [{ label: "The request", url: "https://example.com/issues/1" }],
        }),
        JSON.stringify({
          type: "object",
          properties: {
            choice: { type: "string" },
            reason: { type: "string" },
            note: { type: "string" },
            answeredAt: { type: "string" },
          },
          required: ["choice", "note"],
        }),
      );
      const text = yield* build();
      assert.include(text, "<thread_workflow_context>");
      assert.include(text, "</thread_workflow_context>");
      assert.include(text, 'run run-1 (workflow "release"): waiting');
      assert.include(text, "plan [agent/completed");
      assert.include(text, "thread child-1");
      assert.include(text, "Plan: change ws.ts, then review.");
      assert.include(text, "build [agent/failed");
      assert.include(text, "the dependency is down");
      assert.include(text, 'open question "approve"');
      assert.include(text, "title: Ship it?");
      assert.include(text, "body: Diff is small.");
      assert.include(text, '"No" (reason required)');
      assert.include(text, "https://example.com/issues/1");
      assert.include(text, "note (string, required)");
      assert.include(text, "t3_thread_read");
      assert.include(text, "t3_workflow");
      assert.include(text, "workflow_launch_request");
      assert.notInclude(text, "Workflow tools are not offered");
      assert.isTrue(text.length <= 4_000, `snapshot is ${text.length} characters`);
    }),
  ),
);

it.effect("runs that have not ended come first, and at most three runs are told", () =>
  withContext(
    Effect.gen(function* () {
      yield* run("old-1", {
        status: "completed",
        endedAt: "2026-01-01T00:05:00.000Z",
        updatedAt: "2026-01-01T00:05:00.000Z",
      });
      yield* run("old-2", {
        status: "completed",
        endedAt: "2026-01-01T00:06:00.000Z",
        updatedAt: "2026-01-01T00:06:00.000Z",
      });
      yield* run("old-3", {
        status: "completed",
        endedAt: "2026-01-01T00:07:00.000Z",
        updatedAt: "2026-01-01T00:07:00.000Z",
      });
      yield* run("live", { status: "waiting", updatedAt: "2026-01-01T00:01:00.000Z" });
      yield* run("elsewhere", { thread: OTHER_THREAD });
      const text = yield* build();
      const order = ["live", "old-3", "old-2"].map((runId) => text.indexOf(`run ${runId} (`));
      assert.isTrue(
        order.every((at) => at >= 0),
        text,
      );
      assert.deepStrictEqual(
        [...order].toSorted((left, right) => left - right),
        order,
      );
      assert.notInclude(text, "run old-1 (");
      assert.notInclude(text, "run elsewhere (");
    }),
  ),
);

it.effect("a snapshot longer than the bound is cut to it", () =>
  withContext(
    Effect.gen(function* () {
      yield* run("run-1", { status: "waiting" });
      for (let at = 0; at < 8; at += 1) {
        yield* step("run-1", `step-${at}`, {
          said: "x".repeat(2_000),
          startedAt: `2026-01-01T00:00:0${at}.000Z`,
        });
      }
      const text = yield* build();
      assert.isTrue(text.length <= 4_000, `snapshot is ${text.length} characters`);
      assert.include(text, "<thread_workflow_context>");
      assert.include(text, "</thread_workflow_context>");
      // The steps no room was left for are the oldest, and are left out whole.
      assert.notInclude(text, "step-0");
    }),
  ),
);

it.effect("a database without the engine's tables reads as a thread with no runs", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-no-workflows-" });
    const empty = yield* Effect.provide(
      build(),
      ThreadWorkflowContextService.layer.pipe(
        Layer.provideMerge(
          NodeSqliteClient.layer({ filename: path.join(directory, "empty.sqlite") }),
        ),
      ),
    );
    assert.strictEqual(empty, "");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
