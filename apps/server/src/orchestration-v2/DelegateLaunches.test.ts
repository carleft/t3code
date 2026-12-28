import { assert, it } from "@effect/vitest";
import { RunAttemptId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import {
  applyUsageLimitsUpdate,
  makeUnavailableUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";

const instanceId = ProviderInstanceId.make("codex");
const parent = ThreadId.make("thread:parent");
const slot = { capacity: 1, release: Effect.void };

const baseMs = Date.parse("2027-01-15T00:00:00.000Z");
const resetMs = baseMs + 5 * 60_000;
const extendedResetMs = baseMs + 10 * 60_000;

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const observeContext = () => ({
  timedRetries: new Map<string, number>(),
  model: "gpt-6.1-sol",
});

const window = (usedPercent: number, resetsAtMs: number): ServerProviderUsageWindow => ({
  id: "primary",
  kind: "session",
  label: "Session",
  usedPercent,
  resetsAt: iso(resetsAtMs),
});

const codexSnapshot = (usageLimits: ServerProviderUsageLimits): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated", type: "chatgpt", email: "a@example.com" },
  checkedAt: usageLimits.checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits,
});

const official = (checkedAtMs: number, usedPercent: number, resetsAtMs = resetMs) =>
  codexSnapshot({
    checkedAt: iso(checkedAtMs),
    windows: [window(usedPercent, resetsAtMs)],
  });

const displayOnly = (checkedAtMs: number, usedPercent: number, resetsAtMs = extendedResetMs) =>
  ({
    ...codexSnapshot({
      checkedAt: iso(checkedAtMs),
      windows: [window(usedPercent, resetsAtMs)],
      displayOnly: true,
    }),
    auth: {
      status: "authenticated",
      type: "chatgpt",
      email: "a@example.com",
      endpoint: "http://127.0.0.1:8317",
    },
  }) satisfies ServerProvider;

// A probeFailed snapshot followed by a token tick; usageReports expands this into a
// full report and a partial report, both of which must keep the display-only marker.
const displayOnlyTick = (checkedAtMs: number, usedPercent: number, resetsAtMs = extendedResetMs) =>
  ({
    ...codexSnapshot(
      applyUsageLimitsUpdate({
        previous: makeUnavailableUsageLimits({
          checkedAt: iso(checkedAtMs - 1_000),
          reason: "probeFailed",
          displayOnly: true,
        }),
        checkedAt: iso(checkedAtMs),
        update: { windows: [window(usedPercent, resetsAtMs)] },
      })!,
    ),
    auth: {
      status: "authenticated",
      type: "chatgpt",
      email: "a@example.com",
      endpoint: "http://127.0.0.1:8317",
    },
  }) satisfies ServerProvider;

const customEndpointA = (
  checkedAtMs: number,
  usedPercent: number,
  resetsAtMs = resetMs,
): ServerProvider => ({
  ...codexSnapshot({
    checkedAt: iso(checkedAtMs),
    windows: [window(usedPercent, resetsAtMs)],
  }),
  auth: {
    status: "authenticated",
    type: "chatgpt",
    email: "a@example.com",
    workspaceId: "ws-custom",
    endpoint: "https://custom.example",
  },
});

const magpieB = (checkedAtMs: number, usedPercent: number, resetsAtMs: number): ServerProvider => ({
  ...codexSnapshot({
    checkedAt: iso(checkedAtMs),
    windows: [window(usedPercent, resetsAtMs)],
    displayOnly: true,
  }),
  auth: {
    status: "authenticated",
    type: "chatgpt",
    email: "a@example.com",
    workspaceId: "ws-magpie",
    endpoint: "http://127.0.0.1:8317",
  },
});

// Mirrors CodexAdapter's isUsageLoginCurrent: a session captured at openSession
// rejects events once the adapter's current login belongs to another account.
const sessionIsCurrent =
  (sessionAccount: string, currentAccount: string) => (retryLogin?: ServerProvider["auth"]) => {
    const confirmed =
      retryLogin?.email && retryLogin.workspaceId
        ? `${retryLogin.email}\0${retryLogin.workspaceId}`
        : undefined;
    if (confirmed && sessionAccount !== confirmed) return false;
    return sessionAccount === currentAccount;
  };

const failureItem = (updatedAtMs: number, resetAtMs?: number) => ({
  id: TurnItemId.make("retry"),
  providerThreadId: null,
  startedAt: null,
  status: "failed" as const,
  failure: {
    class: "usage_limit" as const,
    message: "usage limit reached",
    code: null,
    retryable: false,
    resetAt: resetAtMs === undefined ? null : iso(resetAtMs),
  },
  updatedAt: DateTime.makeUnsafe(updatedAtMs),
});

const fakeInstance = {
  instanceId,
  driverKind: ProviderDriverKind.make("codex"),
  snapshot: { getSnapshot: Effect.succeed(codexSnapshot({ checkedAt: iso(baseMs), windows: [] })) },
} as unknown as ProviderInstance;

const testLayer = (input: {
  readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly streamChanges: Stream.Stream<ReadonlyArray<ServerProvider>>;
  readonly instance?: ProviderInstance;
}) => {
  const instance = input.instance ?? fakeInstance;
  return DelegateLaunches.layer.pipe(
    Layer.provide(
      Layer.succeed(
        ProviderInstanceRegistry.ProviderInstanceRegistry,
        ProviderInstanceRegistry.ProviderInstanceRegistry.of({
          getInstance: () => Effect.succeed(instance),
          listInstances: Effect.succeed([instance]),
          listUnavailable: Effect.succeed([]),
          streamChanges: Stream.empty,
          subscribeChanges: Effect.die("unexpected"),
        }),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        ProviderRegistry.ProviderRegistry,
        ProviderRegistry.ProviderRegistry.of({
          getProviders: input.getProviders,
          preloadAdapter: () => Effect.void,
          refresh: () => input.getProviders,
          refreshInstance: () => input.getProviders,
          reloadSecretsAndRefresh: () => input.getProviders,
          rebuildMissingAndRefresh: input.getProviders,
          applySecretAndRefresh: () => input.getProviders,
          prepareUpdate: () => Effect.void,
          refreshAfterUpdate: () => input.getProviders,
          refreshWorkspaceSnapshot: () => input.getProviders,
          rescanWorkspace: () => Effect.void,
          runtimeModeLimits: () => Effect.succeed([]),
          invalidateModelCaches: () => Effect.void,
          refreshModelCatalog: Effect.void,
          refreshUsageLimits: () => Effect.void,
          getProviderMaintenanceCapabilitiesForInstance: () => Effect.die("unexpected"),
          setProviderMaintenanceActionState: () => input.getProviders,
          streamChanges: input.streamChanges,
        }),
      ),
    ),
  );
};

it.effect("a display-only full 100% report does not create a delegate quota hold", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(baseMs);
    const changes = yield* Queue.unbounded<ReadonlyArray<ServerProvider>>();
    const layer = testLayer({
      getProviders: Effect.succeed([displayOnly(baseMs + 5_000, 100)]),
      streamChanges: Stream.fromQueue(changes),
    });
    yield* Effect.gen(function* () {
      const launches = yield* DelegateLaunches.DelegateLaunches;
      yield* launches.observe(instanceId, failureItem(baseMs), observeContext());
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(yield* launches.quotaBlocks, []);
      yield* Effect.gen(function* () {
        const admission = yield* launches.acquire(
          instanceId,
          parent,
          RunAttemptId.make("display-only-full"),
          slot,
          "gpt-6.1-sol",
        );
        assert.isTrue(yield* admission.valid);
      }).pipe(Effect.scoped);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("an official full 100% report still creates a delegate quota hold", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(baseMs);
    const changes = yield* Queue.unbounded<ReadonlyArray<ServerProvider>>();
    const layer = testLayer({
      getProviders: Effect.succeed([official(baseMs + 1_000, 100)]),
      streamChanges: Stream.fromQueue(changes),
    });
    yield* Effect.gen(function* () {
      const launches = yield* DelegateLaunches.DelegateLaunches;
      yield* launches.observe(instanceId, failureItem(baseMs), observeContext());
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);
      yield* TestClock.adjust("5 minutes");
      assert.deepStrictEqual(yield* launches.quotaBlocks, []);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "display-only full, partial, and low reports neither extend nor clear an existing hold",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(baseMs);
      const changes = yield* Queue.unbounded<{
        readonly snapshots: ReadonlyArray<ServerProvider>;
        readonly done: Deferred.Deferred<void>;
      }>();
      const publish = (snapshots: ReadonlyArray<ServerProvider>) =>
        Effect.gen(function* () {
          const done = yield* Deferred.make<void>();
          yield* Queue.offer(changes, { snapshots, done });
          yield* Deferred.await(done);
        });
      const layer = testLayer({
        getProviders: Effect.succeed([official(baseMs + 1_000, 100)]),
        streamChanges: Stream.fromQueue(changes).pipe(
          Stream.flatMap(({ snapshots, done }) =>
            Stream.make(snapshots).pipe(
              Stream.concat(
                Stream.fromEffect(Deferred.succeed(done, undefined)).pipe(Stream.drain),
              ),
            ),
          ),
        ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* DelegateLaunches.DelegateLaunches;
        yield* launches.observe(instanceId, failureItem(baseMs), observeContext());
        yield* TestClock.adjust("2 seconds");
        assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

        yield* publish([displayOnly(baseMs + 3_000, 100)]);
        assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

        yield* publish([displayOnlyTick(baseMs + 4_000, 100)]);
        assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

        yield* publish([displayOnly(baseMs + 5_000, 0)]);
        assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

        // The hold still expires at its original reset rather than the extended one.
        yield* TestClock.adjust("5 minutes");
        assert.deepStrictEqual(yield* launches.quotaBlocks, []);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("an official low-usage report still clears an existing delegate quota hold", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(baseMs);
    const changes = yield* Queue.unbounded<{
      readonly snapshots: ReadonlyArray<ServerProvider>;
      readonly done: Deferred.Deferred<void>;
    }>();
    const publish = (snapshots: ReadonlyArray<ServerProvider>) =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<void>();
        yield* Queue.offer(changes, { snapshots, done });
        yield* Deferred.await(done);
      });
    const layer = testLayer({
      getProviders: Effect.succeed([official(baseMs + 1_000, 100)]),
      streamChanges: Stream.fromQueue(changes).pipe(
        Stream.flatMap(({ snapshots, done }) =>
          Stream.make(snapshots).pipe(
            Stream.concat(Stream.fromEffect(Deferred.succeed(done, undefined)).pipe(Stream.drain)),
          ),
        ),
      ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* DelegateLaunches.DelegateLaunches;
      yield* launches.observe(instanceId, failureItem(baseMs), observeContext());
      yield* TestClock.adjust("2 seconds");
      assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

      yield* publish([official(baseMs + 3_000, 0)]);
      assert.deepStrictEqual(yield* launches.quotaBlocks, []);
      yield* Effect.gen(function* () {
        const admission = yield* launches.acquire(
          instanceId,
          parent,
          RunAttemptId.make("official-recovery"),
          slot,
          "gpt-6.1-sol",
        );
        assert.isTrue(yield* admission.valid);
      }).pipe(Effect.scoped);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "a real usage-limit terminal on a magpie endpoint blocks after switching from a custom endpoint",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(baseMs);
      const snapshotRef = yield* Ref.make<ServerProvider>(customEndpointA(baseMs + 1_000, 100));
      const changes = yield* Queue.unbounded<{
        readonly snapshots: ReadonlyArray<ServerProvider>;
        readonly done: Deferred.Deferred<void>;
      }>();
      const publish = (snapshot: ServerProvider) =>
        Effect.gen(function* () {
          yield* Ref.set(snapshotRef, snapshot);
          const done = yield* Deferred.make<void>();
          yield* Queue.offer(changes, { snapshots: [snapshot], done });
          yield* Deferred.await(done);
        });
      const instance = {
        instanceId,
        driverKind: ProviderDriverKind.make("codex"),
        snapshot: { getSnapshot: Ref.get(snapshotRef) },
      } as unknown as ProviderInstance;
      const layer = testLayer({
        getProviders: Ref.get(snapshotRef).pipe(Effect.map((snapshot) => [snapshot])),
        streamChanges: Stream.fromQueue(changes).pipe(
          Stream.flatMap(({ snapshots, done }) =>
            Stream.make(snapshots).pipe(
              Stream.concat(
                Stream.fromEffect(Deferred.succeed(done, undefined)).pipe(Stream.drain),
              ),
            ),
          ),
        ),
        instance,
      });
      yield* Effect.gen(function* () {
        const launches = yield* DelegateLaunches.DelegateLaunches;
        // A real custom-endpoint report records login A and its 100% hold.
        yield* launches.observe(instanceId, failureItem(baseMs), observeContext());
        yield* TestClock.adjust("2 seconds");
        assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

        // Switching the instance to local magpie updates the login identity only:
        // its display-only 100% window must not clear or extend A's hold.
        yield* TestClock.adjust("1 second");
        yield* publish(magpieB(baseMs + 3_000, 100, extendedResetMs));
        assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

        // A's hold expires at its own reset, not at the display-only window's.
        yield* TestClock.adjust("5 minutes");
        assert.deepStrictEqual(yield* launches.quotaBlocks, []);

        // A real terminal on B is attributed to the current login B, not stale A.
        const bTerminalMs = baseMs + 5 * 60_000 + 3_000;
        const bResetMs = bTerminalMs + 5 * 60_000;
        const extendedMs = bResetMs + 5 * 60_000;
        yield* launches.observe(instanceId, failureItem(bTerminalMs, bResetMs), {
          ...observeContext(),
          isUsageLoginCurrent: sessionIsCurrent(
            "a@example.com\0ws-magpie",
            "a@example.com\0ws-magpie",
          ),
        });
        assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

        // A stale A-session event is rejected and must not extend B's hold.
        yield* launches.observe(instanceId, failureItem(bTerminalMs, extendedMs), {
          ...observeContext(),
          isUsageLoginCurrent: sessionIsCurrent(
            "a@example.com\0ws-custom",
            "a@example.com\0ws-magpie",
          ),
        });
        assert.deepStrictEqual(yield* launches.quotaBlocks, [[instanceId, null]]);

        // B's hold expires at its own reset, proving the stale session did not extend it.
        yield* TestClock.adjust("5 minutes");
        assert.deepStrictEqual(yield* launches.quotaBlocks, []);

        // A late event whose source is still the stale custom endpoint is rejected too.
        yield* Ref.set(snapshotRef, customEndpointA(baseMs + 1_000, 0));
        yield* launches.observe(instanceId, failureItem(bResetMs, extendedMs), observeContext());
        assert.deepStrictEqual(yield* launches.quotaBlocks, []);
      }).pipe(Effect.provide(layer));
    }),
);
