import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CodexSettings } from "@t3tools/contracts/settings";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";
import type * as CodexClient from "effect-codex-app-server/client";
import * as CodexErrors from "effect-codex-app-server/errors";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  applyPreferredCodexDefaultModel,
  checkCodexProviderStatus,
  codexCustomEndpoint,
  codexQuotaIsDisplayOnly,
  codexRoutesSpendNativeQuota,
  codexSupportedRuntimeModes,
  makeCodexAppServerHelper,
  makeCodexSkillsProbe,
  mapCodexModelCapabilities,
  probeCodexUsageLimits,
  shouldRefreshCodexProviderOnInterval,
  type CodexAppServerProviderSnapshot,
} from "./CodexProvider.ts";

const defaultCodexSettings = Schema.decodeSync(CodexSettings)({});

function makeFakeCodexAppServers(sound = false) {
  const helpers: Array<{
    readonly codexHome: unknown;
    readonly crash: Effect.Effect<void>;
    readonly requests: Array<unknown>;
    closed: boolean;
  }> = [];
  // `busy` stands in for `pgrep -g`: whether Codex's process group still runs its startup work.
  const startupWork = {
    busy: false,
    loadSound: Deferred.makeUnsafe<Effect.Effect<void>>(),
    polled: Deferred.makeUnsafe<void>(),
    holdAccount: false,
    holdConfig: false,
    configRequested: Deferred.makeUnsafe<void>(),
    accountRequested: Deferred.makeUnsafe<void>(),
  };
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      if (command._tag === "StandardCommand" && command.command === "pgrep") {
        yield* Deferred.succeed(startupWork.polled, undefined);
        const code = ChildProcessSpawner.ExitCode(startupWork.busy ? 0 : 1);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(code),
          exitStatus: Effect.succeed({ _tag: "Exited", code } as const),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: startupWork.busy ? Stream.make(new TextEncoder().encode("1\n")) : Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exited = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const crash = Deferred.succeed(exited, ChildProcessSpawner.ExitCode(1)).pipe(
        Effect.andThen(Queue.end(output)),
        Effect.asVoid,
      );
      const helper = {
        codexHome: command._tag === "StandardCommand" ? command.options.env?.CODEX_HOME : undefined,
        crash,
        requests: [] as Array<unknown>,
        closed: false,
      };
      helpers.push(helper);
      yield* Effect.addFinalizer(() => Effect.sync(() => (helper.closed = true)));
      let soundReady = false;
      const respond = (id: unknown, result: unknown) =>
        Queue.offer(output, new TextEncoder().encode(`${JSON.stringify({ id, result })}\n`));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(900_000_000 + helpers.length),
        exitCode: Deferred.await(exited),
        exitStatus: Effect.map(Deferred.await(exited), (code) => ({ _tag: "Exited", code })),
        isRunning: Effect.map(Deferred.isDone(exited), (done) => !done),
        kill: () => crash,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.forEach((chunk: string | Uint8Array) =>
          Effect.forEach(
            (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))
              .split("\n")
              .filter(Boolean),
            (line) => {
              const frame = JSON.parse(line) as {
                readonly id?: number;
                readonly method: string;
                readonly params?: { readonly cwds: ReadonlyArray<string> };
              };
              if (frame.id === undefined) return Effect.void;
              if (frame.method === "initialize") {
                return respond(frame.id, {
                  codexHome: "/codex-home",
                  platformFamily: "unix",
                  platformOs: "linux",
                  userAgent: "codex/0.0.0",
                });
              }
              if (startupWork.holdConfig) {
                if (frame.method === "account/read")
                  return respond(frame.id, {
                    account: { type: "chatgpt", email: "a@example.com", planType: "pro" },
                    requiresOpenaiAuth: true,
                  });
                if (frame.method === "config/read")
                  return Deferred.succeed(startupWork.configRequested, undefined);
                if (frame.method === "configRequirements/read") return respond(frame.id, {});
              }
              if (frame.method === "account/read") {
                return startupWork.holdAccount
                  ? Deferred.succeed(startupWork.accountRequested, undefined)
                  : respond(frame.id, { account: null, requiresOpenaiAuth: true });
              }
              if (frame.method === "plugin/installed") {
                const plugin = {
                  id: "audiogen@openai-curated-remote",
                  name: "audiogen",
                  source: { type: "remote" },
                  installed: true,
                  enabled: true,
                  authPolicy: "ON_USE",
                  installPolicy: "AVAILABLE",
                };
                return respond(frame.id, {
                  marketplaces: sound ? [{ name: "openai-curated-remote", plugins: [plugin] }] : [],
                  marketplaceLoadErrors: [],
                }).pipe(
                  Effect.andThen(
                    Deferred.succeed(
                      startupWork.loadSound,
                      Effect.gen(function* () {
                        soundReady = true;
                        yield* Queue.offer(
                          output,
                          new TextEncoder().encode('{"method":"skills/changed","params":{}}\n'),
                        );
                      }),
                    ),
                  ),
                );
              }
              helper.requests.push(frame.params);
              return respond(frame.id, {
                data: (frame.params?.cwds ?? []).map((cwd) => ({
                  cwd,
                  errors: [],
                  skills: [
                    ...(soundReady
                      ? [
                          {
                            name: "audiogen:generate-audio",
                            pluginId: "audiogen@openai-curated-remote",
                            path: "/plugins/audiogen/skills/generate-audio/SKILL.md",
                            enabled: true,
                            description: "Generate audio clips",
                            scope: "user",
                          },
                        ]
                      : []),
                    {
                      name: `skill-in-${cwd}`,
                      path: `${cwd}/SKILL.md`,
                      enabled: true,
                      description: "",
                      scope: "repo",
                    },
                  ],
                })),
              });
            },
            { discard: true },
          ),
        ),
        stdout: Stream.fromQueue(output),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { helpers, spawner, startupWork };
}

it.effect(
  "the first Codex workspace scan includes Sound when remote skills load after startup",
  () =>
    Effect.gen(function* () {
      const { spawner, startupWork } = makeFakeCodexAppServers(true);
      const probe = yield* makeCodexSkillsProbe().pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      const scan = yield* probe({ binaryPath: "codex", cwd: "/project", environment: {} }).pipe(
        Effect.forkChild,
      );
      const loadSound = yield* Deferred.await(startupWork.loadSound);
      yield* TestClock.adjust(0);
      yield* loadSound;
      const skills = yield* Fiber.join(scan);
      assert.deepStrictEqual(
        skills.map(({ name, displayName }) => displayName ?? name),
        ["Sound", "skill-in-/project"],
      );
      assert.strictEqual(skills[0]?.name, "audiogen:generate-audio");
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("reuses one Codex skills helper per launch until it idles out", () =>
  Effect.gen(function* () {
    const { helpers, spawner } = makeFakeCodexAppServers();
    const providerScope = yield* Scope.make();
    const probe = yield* makeCodexSkillsProbe().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Scope.provide(providerScope),
    );
    const read = (cwd: string, homePath = "/home-a") =>
      probe({ binaryPath: "codex", homePath, cwd, environment: {} }).pipe(
        Effect.map((skills) => skills.map((skill) => skill.name)),
      );

    assert.deepStrictEqual(yield* read("/alpha"), ["skill-in-/alpha"]);
    assert.deepStrictEqual(yield* read("/beta"), ["skill-in-/beta"]);
    assert.strictEqual(helpers.length, 1);
    assert.deepStrictEqual(helpers[0]!.requests, [
      { cwds: ["/alpha"], forceReload: true },
      { cwds: ["/beta"], forceReload: true },
    ]);

    // Another home is another launch identity; the previous helper retires at once.
    assert.deepStrictEqual(yield* read("/alpha", "/home-b"), ["skill-in-/alpha"]);
    assert.strictEqual(helpers.length, 2);
    assert.strictEqual(helpers[0]!.closed, true);
    assert.strictEqual(helpers[1]!.codexHome, "/home-b");

    // A helper that exits is replaced within the same read.
    yield* helpers[1]!.crash;
    assert.deepStrictEqual(yield* read("/beta", "/home-b"), ["skill-in-/beta"]);
    assert.strictEqual(helpers.length, 3);

    yield* TestClock.adjust("29 seconds");
    assert.strictEqual(helpers[2]!.closed, false);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(helpers[2]!.closed, true);
    assert.deepStrictEqual(yield* read("/alpha", "/home-b"), ["skill-in-/alpha"]);
    assert.strictEqual(helpers.length, 4);

    yield* Scope.close(providerScope, Exit.void);
    assert.strictEqual(helpers[3]!.closed, true);
  }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("closing the provider stops a probed Codex during or after the probe", () =>
  Effect.gen(function* () {
    const { helpers, spawner, startupWork } = makeFakeCodexAppServers();
    const check = (providerScope: Scope.Scope) =>
      checkCodexProviderStatus(defaultCodexSettings, undefined, {}).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(Scope.Scope, providerScope),
      );
    startupWork.busy = true;

    // The snapshot does not wait for Codex's startup work, but shutdown does not either.
    const afterProbe = yield* Scope.make();
    assert.strictEqual((yield* check(afterProbe)).status, "error");
    yield* Deferred.await(startupWork.polled);
    assert.strictEqual(helpers[0]!.closed, false);
    yield* Scope.close(afterProbe, Exit.void);
    assert.strictEqual(helpers[0]!.closed, true);

    // Shutdown can also interrupt a probe in flight, after the provider scope started closing.
    startupWork.holdAccount = true;
    const duringProbe = yield* Scope.make();
    yield* Effect.forkIn(check(duringProbe), duringProbe);
    yield* Deferred.await(startupWork.accountRequested);
    yield* Scope.close(duringProbe, Exit.void);
    assert.strictEqual(helpers[1]!.closed, true);
  }).pipe(Effect.provide(NodeServices.layer), Effect.provideService(HostProcess.Platform, "linux")),
);

it.effect("a full Codex check retries an unanswered config read", () =>
  Effect.gen(function* () {
    const { spawner, startupWork } = makeFakeCodexAppServers();
    startupWork.holdConfig = true;
    const result = yield* checkCodexProviderStatus(defaultCodexSettings, undefined, {}).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.forkScoped,
    );
    yield* Deferred.await(startupWork.configRequested);
    yield* TestClock.adjust("4 seconds");
    const snapshot = yield* Fiber.join(result);
    assert.equal(snapshot.usageLimits?.unavailable?.reason, "probeFailed");
    assert.isTrue(snapshot.auth.endpointUnknown);
    assert.isTrue(shouldRefreshCodexProviderOnInterval(snapshot));
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    Effect.provideService(HostProcess.Platform, "linux"),
  ),
);

it("maps current Codex model capability fields", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: [],
    defaultReasoningEffort: "super-high",
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    availableAccessPrograms: { cyber: ["standard", "daybreakBlue"] },
    defaultServiceTier: "flex",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "Lower latency responses.",
      },
      {
        id: "flex",
        name: "Flex",
        description: "Lower-cost asynchronous routing.",
      },
    ],
    supportedReasoningEfforts: [
      {
        description: "Maximum reasoning",
        reasoningEffort: "super-high",
      },
    ],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [{ id: "super-high", label: "super-high", isDefault: true }],
      currentValue: "super-high",
    },
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard" },
        {
          id: "priority",
          label: "Fast",
          description: "Lower latency responses.",
        },
        {
          id: "flex",
          label: "Flex",
          description: "Lower-cost asynchronous routing.",
          isDefault: true,
        },
      ],
      currentValue: "flex",
    },
    {
      id: "cyberAccessProgram",
      label: "Cyber Access",
      type: "select",
      options: [
        { id: "standard", label: "Standard", isDefault: true },
        { id: "daybreakBlue", label: "Daybreak Blue" },
      ],
      currentValue: "standard",
    },
  ]);
});

it("uses standard routing when the catalog has no default service tier", () => {
  const capabilities = mapCodexModelCapabilities({
    additionalSpeedTiers: ["fast"],
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    description: "Test model",
    displayName: "GPT Test",
    hidden: false,
    id: "gpt-test",
    isDefault: true,
    model: "gpt-test",
    serviceTiers: [
      {
        id: "priority",
        name: "Fast",
        description: "1.5x speed, increased usage",
      },
      {
        id: "ultrafast",
        name: "Ultrafast",
        description: "The fastest available responses for latency-sensitive work.",
      },
    ],
    supportedReasoningEfforts: [],
  });

  assert.deepStrictEqual(capabilities.optionDescriptors, [
    {
      id: "serviceTier",
      label: "Service Tier",
      type: "select",
      options: [
        { id: "default", label: "Standard", isDefault: true },
        {
          id: "priority",
          label: "Fast",
          description: "1.5x speed, increased usage",
        },
        {
          id: "ultrafast",
          label: "Ultrafast",
          description: "Even faster, more expensive",
        },
      ],
      currentValue: "default",
    },
  ]);
});

it("marks the most preferred available model as default", () => {
  const models = applyPreferredCodexDefaultModel([
    { slug: "gpt-5.6-terra", name: "GPT-5.6-Terra", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, isDefault: true, capabilities: null },
  ]);

  assert.deepStrictEqual(
    models.map((model) => ({ slug: model.slug, isDefault: model.isDefault })),
    [
      { slug: "gpt-5.6-terra", isDefault: true },
      { slug: "gpt-5.4", isDefault: undefined },
    ],
  );
});

it("reports native quota for official routes and strict local magpie routes", () => {
  const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
  const apiKey = { type: "apiKey" } as const;
  const magpieUrl = "http://127.0.0.1:8317/backend-api/codex";
  const magpieConfig = { openai_base_url: magpieUrl };
  const magpieProvider = {
    model_provider: "magpie",
    model_providers: { magpie: { base_url: magpieUrl } },
  };
  const hub = {
    model_provider: "hub",
    model_providers: { hub: { base_url: "https://hub.example.com/v1" } },
  };
  const cases: ReadonlyArray<
    readonly [
      name: string,
      account: typeof chatgpt | typeof apiKey | null,
      requiresOpenaiAuth: boolean,
      config: unknown,
      expected: boolean,
    ]
  > = [
    // Official routes keep their existing behavior.
    ["default route", chatgpt, true, {}, true],
    [
      "official api base url",
      chatgpt,
      true,
      { openai_base_url: "https://api.openai.com/v1" },
      true,
    ],
    [
      "official chatgpt base url",
      chatgpt,
      true,
      { openai_base_url: "https://chatgpt.com/x" },
      true,
    ],
    ["official route without account", null, true, {}, true],
    ["openai proxy url", chatgpt, true, { openai_base_url: "https://proxy.example.com" }, false],
    ["custom provider", chatgpt, true, hub, false],
    ["unknown provider id", chatgpt, true, { model_provider: "missing" }, false],
    ["unreadable config", chatgpt, true, null, false],
    ["login not required", chatgpt, false, {}, false],
    ["api key", apiKey, true, {}, false],
    // Local magpie routes.
    ["magpie 127.0.0.1", chatgpt, true, magpieConfig, true],
    [
      "magpie localhost",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex" },
      true,
    ],
    [
      "magpie ipv6 loopback",
      chatgpt,
      true,
      { openai_base_url: "http://[::1]:8317/backend-api/codex" },
      true,
    ],
    [
      "magpie trailing slash",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex/" },
      true,
    ],
    [
      "magpie https default port",
      chatgpt,
      true,
      { openai_base_url: "https://127.0.0.1/backend-api/codex" },
      true,
    ],
    [
      "magpie uppercase host",
      chatgpt,
      true,
      { openai_base_url: "http://LOCALHOST:8317/backend-api/codex" },
      true,
    ],
    ["magpie selected provider", chatgpt, true, magpieProvider, true],
    [
      "magpie selected provider ignores official openai_base_url",
      chatgpt,
      true,
      {
        model_provider: "magpie",
        openai_base_url: "https://api.openai.com/v1",
        model_providers: { magpie: { base_url: magpieUrl } },
      },
      true,
    ],
    ["magpie api key", apiKey, true, magpieConfig, false],
    ["magpie login not required", chatgpt, false, magpieConfig, false],
    ["magpie without account", null, true, magpieConfig, false],
    [
      "magpie external proxy",
      chatgpt,
      true,
      { openai_base_url: "http://proxy.example.com:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie other loopback",
      chatgpt,
      true,
      { openai_base_url: "http://127.0.0.2:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie shorthand ipv4",
      chatgpt,
      true,
      { openai_base_url: "http://127.1:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie integer ipv4",
      chatgpt,
      true,
      { openai_base_url: "http://2130706433:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie mapped ipv6",
      chatgpt,
      true,
      { openai_base_url: "http://[::ffff:127.0.0.1]:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie non-canonical ipv6",
      chatgpt,
      true,
      { openai_base_url: "http://[0:0:0:0:0:0:0:1]:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie trailing dot host",
      chatgpt,
      true,
      { openai_base_url: "http://localhost.:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie subdomain",
      chatgpt,
      true,
      { openai_base_url: "http://sub.localhost:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie path suffix",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex/v1" },
      false,
    ],
    [
      "magpie path prefix",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/v1/backend-api/codex" },
      false,
    ],
    [
      "magpie double trailing slash",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex//" },
      false,
    ],
    [
      "magpie dot segment",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/./codex" },
      false,
    ],
    [
      "magpie parent dot segment",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex/../codex" },
      false,
    ],
    [
      "magpie encoded slash",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api%2Fcodex" },
      false,
    ],
    [
      "magpie encoded trailing slash",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex%2F" },
      false,
    ],
    [
      "magpie path case",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/Backend-API/codex" },
      false,
    ],
    [
      "magpie query",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex?x=1" },
      false,
    ],
    [
      "magpie empty query",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex?" },
      false,
    ],
    [
      "magpie fragment",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex#x" },
      false,
    ],
    [
      "magpie empty fragment",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex#" },
      false,
    ],
    [
      "magpie credentials",
      chatgpt,
      true,
      { openai_base_url: "http://user:secret@localhost:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie username",
      chatgpt,
      true,
      { openai_base_url: "http://user@localhost:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie empty port",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:/backend-api/codex" },
      false,
    ],
    [
      "magpie invalid port",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:99999/backend-api/codex" },
      false,
    ],
    [
      "magpie wrong scheme",
      chatgpt,
      true,
      { openai_base_url: "ftp://localhost:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie backslash path",
      chatgpt,
      true,
      { openai_base_url: "http://localhost\\backend-api\\codex" },
      false,
    ],
    [
      "magpie leading whitespace",
      chatgpt,
      true,
      { openai_base_url: " http://localhost:8317/backend-api/codex" },
      false,
    ],
    [
      "magpie trailing whitespace",
      chatgpt,
      true,
      { openai_base_url: "http://localhost:8317/backend-api/codex " },
      false,
    ],
    ["magpie missing path", chatgpt, true, { openai_base_url: "http://localhost:8317" }, false],
    [
      "magpie malformed base_url",
      chatgpt,
      true,
      { model_provider: "magpie", model_providers: { magpie: { base_url: 123 } } },
      false,
    ],
    [
      "magpie unselected local provider",
      chatgpt,
      true,
      {
        model_provider: "other",
        model_providers: {
          other: { base_url: "https://hub.example.com/v1" },
          magpie: { base_url: magpieUrl },
        },
      },
      false,
    ],
    [
      "magpie openai_base_url ignored by custom provider",
      chatgpt,
      true,
      {
        model_provider: "hub",
        openai_base_url: magpieUrl,
        model_providers: { hub: { base_url: "https://hub.example.com/v1" } },
      },
      false,
    ],
  ];
  for (const [name, account, requiresOpenaiAuth, config, expected] of cases) {
    assert.strictEqual(
      codexRoutesSpendNativeQuota({ account, requiresOpenaiAuth }, config),
      expected,
      name,
    );
  }
});

it("marks only local magpie ChatGPT quota as display-only", () => {
  const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
  const magpieConfig = { openai_base_url: "http://127.0.0.1:8317/backend-api/codex" };
  assert.strictEqual(
    codexQuotaIsDisplayOnly({ account: chatgpt, requiresOpenaiAuth: true }, magpieConfig),
    true,
  );
  assert.strictEqual(
    codexQuotaIsDisplayOnly(
      { account: chatgpt, requiresOpenaiAuth: true },
      {
        model_provider: "magpie",
        model_providers: { magpie: { base_url: "http://localhost/backend-api/codex/" } },
      },
    ),
    true,
  );
  assert.strictEqual(
    codexQuotaIsDisplayOnly({ account: chatgpt, requiresOpenaiAuth: true }, {}),
    false,
  );
  assert.strictEqual(
    codexQuotaIsDisplayOnly(
      { account: chatgpt, requiresOpenaiAuth: true },
      { openai_base_url: "https://chatgpt.com/backend-api/codex" },
    ),
    false,
  );
  assert.strictEqual(
    codexQuotaIsDisplayOnly(
      { account: { type: "apiKey" }, requiresOpenaiAuth: true },
      magpieConfig,
    ),
    false,
  );
  assert.strictEqual(
    codexQuotaIsDisplayOnly({ account: chatgpt, requiresOpenaiAuth: false }, magpieConfig),
    false,
  );
  assert.strictEqual(
    codexQuotaIsDisplayOnly({ account: null, requiresOpenaiAuth: true }, magpieConfig),
    false,
  );
  assert.strictEqual(
    codexQuotaIsDisplayOnly(
      { account: chatgpt, requiresOpenaiAuth: true },
      { openai_base_url: "http://proxy.example.com/backend-api/codex" },
    ),
    false,
  );
});

it("keeps the custom endpoint origin for local magpie routes and official routes", () => {
  const hub = {
    model_provider: "hub",
    model_providers: { hub: { base_url: "https://hub.example.com/v1" } },
  };
  assert.strictEqual(codexCustomEndpoint(hub), "https://hub.example.com");
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "http://127.0.0.1:8317/v1" }),
    "http://127.0.0.1:8317",
  );
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "http://127.0.0.1:8317/backend-api/codex" }),
    "http://127.0.0.1:8317",
  );
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "http://[::1]:8317/backend-api/codex" }),
    "http://[::1]:8317",
  );
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "https://localhost/backend-api/codex/" }),
    "https://localhost",
  );
  assert.strictEqual(
    codexCustomEndpoint({
      model_provider: "magpie",
      model_providers: { magpie: { base_url: "http://127.0.0.1:8317/backend-api/codex" } },
    }),
    "http://127.0.0.1:8317",
  );
  assert.strictEqual(codexCustomEndpoint({ openai_base_url: "https://chatgpt.com/x" }), undefined);
  assert.strictEqual(
    codexCustomEndpoint({ openai_base_url: "https://api.openai.com/v1" }),
    undefined,
  );
  assert.strictEqual(codexCustomEndpoint({}), undefined);
});

it.effect("maps local magpie full-probe quota as display-only and official quota as decisive", () =>
  Effect.gen(function* () {
    const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
    const snapshot = (displayOnlyUsage: boolean): CodexAppServerProviderSnapshot => ({
      account: { account: chatgpt, requiresOpenaiAuth: true },
      nativeUsage: true,
      displayOnlyUsage,
      rateLimits: {
        snapshot: {
          limitId: "codex",
          planType: "pro",
          primary: { usedPercent: 100, resetsAt: 1_784_000_000, windowDurationMins: 300 },
        },
        resetCredits: undefined,
      },
      version: "0.0.0",
      models: [],
      skills: [],
    });
    const check = (displayOnlyUsage: boolean) =>
      Effect.scoped(
        checkCodexProviderStatus(defaultCodexSettings, () =>
          Effect.succeed(snapshot(displayOnlyUsage)),
        ),
      );

    const magpie = yield* check(true);
    assert.strictEqual(magpie.usageLimits?.displayOnly, true);
    assert.deepStrictEqual(
      magpie.usageLimits?.windows.map((window) => window.id),
      ["primary"],
    );

    const official = yield* check(false);
    assert.strictEqual(official.usageLimits?.displayOnly, undefined);
    assert.deepStrictEqual(
      official.usageLimits?.windows.map((window) => window.id),
      ["primary"],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "maps local magpie refresh quota as display-only and official refresh quota as decisive",
  () =>
    Effect.gen(function* () {
      const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
      const rateLimitsResponse = {
        rateLimits: {
          limitId: "codex",
          planType: "pro",
          primary: { usedPercent: 12, resetsAt: 1_784_000_000, windowDurationMins: 300 },
        },
      };
      const limitsOf = (
        result:
          | { readonly usageLimits: ServerProviderUsageLimits; readonly auth?: unknown }
          | ServerProviderUsageLimits
          | undefined,
      ): ServerProviderUsageLimits | undefined =>
        result === undefined ? undefined : "usageLimits" in result ? result.usageLimits : result;
      const probe = (
        account: typeof chatgpt | { type: "apiKey" },
        config: unknown,
        failRateLimits = false,
      ) => {
        const client = {
          request: (method: string) => {
            switch (method) {
              case "account/read":
                return Effect.succeed({ account, requiresOpenaiAuth: true });
              case "config/read":
                return Effect.succeed({ config, origins: {} });
              case "account/rateLimits/read":
                return failRateLimits
                  ? Effect.fail(
                      new CodexErrors.CodexAppServerRequestError({
                        code: -1,
                        errorMessage: "account/rateLimits/read timed out",
                      }),
                    )
                  : Effect.succeed(rateLimitsResponse);
              default:
                return Effect.die(`Unexpected Codex method: ${method}`);
            }
          },
        } as unknown as CodexClient.CodexAppServerClient["Service"];
        const helper = {
          withClient: (
            _input: unknown,
            use: (opened: {
              client: CodexClient.CodexAppServerClient["Service"];
            }) => Effect.Effect<unknown>,
          ) => use({ client }),
          invalidateAll: Effect.void,
        } as unknown as Effect.Success<ReturnType<typeof makeCodexAppServerHelper>>;
        return probeCodexUsageLimits({
          helper,
          codexSettings: defaultCodexSettings,
          environment: {},
        });
      };

      const magpie = yield* probe(chatgpt, {
        openai_base_url: "http://127.0.0.1:8317/backend-api/codex",
      });
      assert.deepInclude(magpie && "auth" in magpie ? magpie.auth : {}, {
        endpoint: "http://127.0.0.1:8317",
      });
      const magpieLimits = limitsOf(magpie);
      assert.strictEqual(magpieLimits?.displayOnly, true);
      assert.deepStrictEqual(
        magpieLimits?.windows.map((window) => window.id),
        ["primary"],
      );

      const official = yield* probe(chatgpt, { openai_base_url: "https://chatgpt.com/x" });
      assert.deepInclude(official && "auth" in official ? official.auth : {}, { endpoint: null });
      const officialLimits = limitsOf(official);
      assert.strictEqual(officialLimits?.displayOnly, undefined);
      assert.deepStrictEqual(
        officialLimits?.windows.map((window) => window.id),
        ["primary"],
      );

      const apiKey = yield* probe(
        { type: "apiKey" },
        { openai_base_url: "http://127.0.0.1:8317/backend-api/codex" },
      );
      const apiKeyLimits = limitsOf(apiKey);
      assert.strictEqual(apiKeyLimits?.displayOnly, undefined);
      assert.strictEqual(apiKeyLimits?.unavailable?.reason, "unsupported");

      const magpieFailed = yield* probe(
        chatgpt,
        { openai_base_url: "http://127.0.0.1:8317/backend-api/codex" },
        true,
      );
      const magpieFailedLimits = limitsOf(magpieFailed);
      assert.strictEqual(magpieFailedLimits?.unavailable?.reason, "probeFailed");
      assert.strictEqual(magpieFailedLimits?.displayOnly, true);

      const officialFailed = yield* probe(
        chatgpt,
        { openai_base_url: "https://chatgpt.com/x" },
        true,
      );
      const officialFailedLimits = limitsOf(officialFailed);
      assert.strictEqual(officialFailedLimits?.unavailable?.reason, "probeFailed");
      assert.strictEqual(officialFailedLimits?.displayOnly, undefined);
    }),
);

it.effect(
  "marks a failed local magpie full probe display-only and keeps official failures decisive",
  () =>
    Effect.gen(function* () {
      const chatgpt = { type: "chatgpt", email: "a@example.com", planType: "pro" } as const;
      const snapshot = (displayOnlyUsage: boolean): CodexAppServerProviderSnapshot => ({
        account: { account: chatgpt, requiresOpenaiAuth: true },
        nativeUsage: true,
        displayOnlyUsage,
        rateLimits: { failure: "account/rateLimits/read timed out" },
        version: "0.0.0",
        models: [],
        skills: [],
      });
      const check = (displayOnlyUsage: boolean) =>
        Effect.scoped(
          checkCodexProviderStatus(defaultCodexSettings, () =>
            Effect.succeed(snapshot(displayOnlyUsage)),
          ),
        );

      const magpie = yield* check(true);
      assert.strictEqual(magpie.usageLimits?.unavailable?.reason, "probeFailed");
      assert.strictEqual(magpie.usageLimits?.displayOnly, true);

      const official = yield* check(false);
      assert.strictEqual(official.usageLimits?.unavailable?.reason, "probeFailed");
      assert.strictEqual(official.usageLimits?.displayOnly, undefined);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it("offers only the modes whose sandbox Codex's managed requirements allow", () => {
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({
      requirements: { allowedSandboxModes: ["read-only", "workspace-write"] },
    }),
    ["approval-required", "auto-accept-edits", "auto"],
  );
  assert.deepStrictEqual(
    codexSupportedRuntimeModes({ requirements: { allowedSandboxModes: ["workspace-write"] } }),
    ["auto-accept-edits", "auto"],
  );
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: null }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes({ requirements: {} }), undefined);
  assert.strictEqual(codexSupportedRuntimeModes(undefined), undefined);
});
