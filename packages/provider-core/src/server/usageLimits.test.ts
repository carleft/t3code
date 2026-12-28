import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import {
  applyUsageLimitsUpdate,
  makeUnavailableUsageLimits,
  resolveUsageLimitsAfterProbe,
  usageReports,
} from "./usageLimits.ts";

const checkedAt = "2026-09-03T12:00:00.000Z";
const session = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;
const weekly = {
  id: "seven_day",
  kind: "weekly",
  label: "Weekly",
  usedPercent: 20,
  windowDurationMins: 10_080,
} as const;
const published = { checkedAt, windows: [session, weekly] };
const now = Date.parse(checkedAt);

const codexProvider = (usageLimits: ServerProviderUsageLimits): ServerProvider => ({
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt,
  models: [],
  slashCommands: [],
  skills: [],
  usageLimits,
});
const exhaustedPrimary = {
  id: "primary",
  kind: "session",
  label: "Session",
  usedPercent: 100,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;

describe("applyUsageLimitsUpdate", () => {
  it("returns the published object itself when no window moved", () => {
    const next = applyUsageLimitsUpdate({
      previous: published,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [
          { ...weekly },
          { id: "five_hour", kind: "session", label: "Session", usedPercent: 40 },
        ],
      },
    });
    expect(next).toBe(published);
    expect(
      applyUsageLimitsUpdate({
        previous: published,
        checkedAt,
        update: { windows: [{ ...weekly, overageAllowed: true }] },
      })?.windows.find((window) => window.id === weekly.id)?.overageAllowed,
    ).toBe(true);
    const scoped = { checkedAt, windows: [{ ...weekly, modelIds: ["opencode/a"] }] };
    const providerScoped = { checkedAt, windows: [{ ...weekly, providerIds: ["opencode"] }] };
    expect(
      applyUsageLimitsUpdate({
        previous: providerScoped,
        checkedAt,
        update: { windows: [{ ...weekly, providerIds: ["console-custom"] }] },
      })?.windows[0]?.providerIds,
    ).toEqual(["console-custom"]);
    expect(
      applyUsageLimitsUpdate({
        previous: scoped,
        checkedAt,
        update: { windows: [{ ...weekly, modelIds: ["opencode/a"] }] },
      }),
    ).toBe(scoped);
    expect(
      applyUsageLimitsUpdate({
        previous: scoped,
        checkedAt,
        update: { windows: [{ ...weekly, modelIds: ["opencode/b"] }] },
      })?.windows[0]?.modelIds,
    ).toEqual(["opencode/b"]);
  });

  it("upserts by id and keeps the reset a percent-only update omits", () => {
    const next = applyUsageLimitsUpdate({
      previous: published,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 55 }],
      },
    });
    expect(next).not.toBe(published);
    expect(next).toEqual({
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 55 }, weekly],
    });
  });

  it("preserves a display-only marker through a partial update", () => {
    const displayOnly = { ...published, displayOnly: true as const };
    const next = applyUsageLimitsUpdate({
      previous: displayOnly,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: {
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 55 }],
      },
    });
    expect(next?.displayOnly).toBe(true);
    expect(next?.windows[0]?.usedPercent).toBe(55);
  });

  it("keeps a failed local-magpie probe display-only through a 100% partial update", () => {
    const failed = makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      displayOnly: true,
    });
    const configTimeout = makeUnavailableUsageLimits({
      checkedAt: "2026-09-03T12:00:03.000Z",
      reason: "probeFailed",
    });
    const next = applyUsageLimitsUpdate({
      previous: resolveUsageLimitsAfterProbe({ published: failed, probed: configTimeout }),
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: { windows: [exhaustedPrimary] },
    });
    expect(next?.displayOnly).toBe(true);
    expect(next?.windows).toEqual([exhaustedPrimary]);
    expect(exhaustedUsageWindow(codexProvider(next!), now, "gpt-6.1-sol")).toBeUndefined();
  });

  it("keeps a failed official probe decisive through a 100% partial update", () => {
    const failed = makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" });
    const next = applyUsageLimitsUpdate({
      previous: failed,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: { windows: [exhaustedPrimary] },
    });
    expect(next?.displayOnly).toBeUndefined();
    expect(exhaustedUsageWindow(codexProvider(next!), now, "gpt-6.1-sol")).toBeDefined();
  });

  it("rejects live updates whose displayOnly route conflicts with the snapshot", () => {
    const official = { checkedAt, windows: [session] };
    expect(
      applyUsageLimitsUpdate({
        previous: official,
        checkedAt: "2026-09-03T12:00:05.000Z",
        update: { windows: [exhaustedPrimary], displayOnly: true },
      }),
    ).toBe(official);
    const displayOnly = { ...official, displayOnly: true as const };
    expect(
      applyUsageLimitsUpdate({
        previous: displayOnly,
        checkedAt: "2026-09-03T12:00:05.000Z",
        update: { windows: [exhaustedPrimary], displayOnly: false },
      }),
    ).toBe(displayOnly);
    expect(
      applyUsageLimitsUpdate({
        previous: undefined,
        checkedAt: "2026-09-03T12:00:05.000Z",
        update: { windows: [exhaustedPrimary], displayOnly: true },
      })?.displayOnly,
    ).toBe(true);
  });

  it("clears a failed probe once a live update delivers windows", () => {
    const failed = makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" });
    const next = applyUsageLimitsUpdate({
      previous: failed,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: { windows: [session] },
    });
    expect(next?.unavailable).toBeUndefined();
    expect(next?.windows).toEqual([session]);
  });

  it("keeps an unsupported marker through a live update", () => {
    const unsupported = makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    const next = applyUsageLimitsUpdate({
      previous: unsupported,
      checkedAt: "2026-09-03T12:00:05.000Z",
      update: { windows: [session] },
    });
    expect(next).toBe(unsupported);
    expect(next?.unavailable).toEqual({ reason: "unsupported" });
  });
});

describe("usageReports", () => {
  it("keeps a display-only marker on full and partial reports", () => {
    const official = { checkedAt, windows: [{ ...session, usedPercent: 100 }] };
    const ticked = applyUsageLimitsUpdate({
      previous: official,
      checkedAt: "2026-09-03T12:00:01.000Z",
      update: { windows: [{ ...session, usedPercent: 90 }] },
    })!;
    const failed = makeUnavailableUsageLimits({
      checkedAt: "2026-09-03T12:00:05.000Z",
      reason: "probeFailed",
      displayOnly: true,
    });
    const resolved = resolveUsageLimitsAfterProbe({ published: ticked, probed: failed })!;
    expect(resolved.displayOnly).toBe(true);
    expect(resolved.windows).toEqual(ticked.windows);
    const reports = usageReports(codexProvider(resolved));
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.every((report) => report.usageLimits?.displayOnly === true)).toBe(true);
    const partial = reports.find((report) => report.partial);
    expect(partial?.usageLimits?.windows).toEqual(ticked.windows);
  });
});

describe("resolveUsageLimitsAfterProbe", () => {
  it("uses read order for windows while taking metadata from the successful probe", () => {
    const live = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [
        { ...session, usedPercent: 95 },
        { ...weekly, usedPercent: 70 },
      ],
      resetCredits: { availableCount: 2 },
      externalUsage: { label: "Old dashboard", url: "https://example.com/old" },
    };
    const probed = {
      ...published,
      windows: [{ ...session, usedPercent: 0 }],
      resetCredits: { availableCount: 1 },
      externalUsage: { label: "Usage dashboard", url: "https://example.com/usage" },
    };

    expect(resolveUsageLimitsAfterProbe({ published: live, probed })).toEqual({
      ...probed,
      checkedAt: live.checkedAt,
      windows: live.windows,
    });

    const sameTime = { ...probed, checkedAt: live.checkedAt };
    const newer = { ...probed, checkedAt: "2026-09-03T12:00:06.000Z" };
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: sameTime })).toEqual(sameTime);
    expect(resolveUsageLimitsAfterProbe({ published: live, probed: newer })).toEqual(newer);
  });

  it("keeps the last good windows through a failed probe but not an unsupported one", () => {
    const failed = { checkedAt, windows: [], unavailable: { reason: "probeFailed" as const } };
    const unsupported = { checkedAt, windows: [], unavailable: { reason: "unsupported" as const } };
    expect(resolveUsageLimitsAfterProbe({ published, probed: failed })).toBe(published);
    expect(resolveUsageLimitsAfterProbe({ published, probed: unsupported })).toBe(unsupported);
    expect(resolveUsageLimitsAfterProbe({ published: undefined, probed: failed })).toBe(failed);
  });

  it("marks retained official windows display-only after a failed local-magpie probe", () => {
    const official = {
      checkedAt,
      windows: [{ ...session, usedPercent: 100 }],
    };
    const magpieFailed = makeUnavailableUsageLimits({
      checkedAt: "2026-09-03T12:00:05.000Z",
      reason: "probeFailed",
      displayOnly: true,
    });
    const resolved = resolveUsageLimitsAfterProbe({
      published: official,
      probed: magpieFailed,
    });
    expect(resolved?.displayOnly).toBe(true);
    expect(resolved?.windows).toEqual(official.windows);
    expect(exhaustedUsageWindow(codexProvider(resolved!), now, "gpt-6.1-sol")).toBeUndefined();
  });

  it("keeps the latest route's windows and quota policy together across probes and ticks", () => {
    const displayOnlyPublished = {
      checkedAt: "2026-09-03T12:00:05.000Z",
      windows: [{ ...session, usedPercent: 100 }],
      displayOnly: true as const,
    };
    const officialProbed = {
      checkedAt: "2026-09-03T12:00:00.000Z",
      windows: [{ ...session, usedPercent: 0 }],
    };
    const resolved = resolveUsageLimitsAfterProbe({
      published: displayOnlyPublished,
      probed: officialProbed,
    });
    expect(resolved).toEqual(displayOnlyPublished);
    expect(exhaustedUsageWindow(codexProvider(resolved!), now)).toBeUndefined();
    const newerOfficial = { ...officialProbed, checkedAt: "2026-09-03T12:00:06.000Z" };
    const tick = applyUsageLimitsUpdate({
      previous: displayOnlyPublished,
      checkedAt: "2026-09-03T12:00:07.000Z",
      update: { windows: [exhaustedPrimary] },
    });
    expect(resolveUsageLimitsAfterProbe({ published: tick, probed: newerOfficial })).toEqual(
      newerOfficial,
    );
    expect(
      resolveUsageLimitsAfterProbe({ published: newerOfficial, probed: displayOnlyPublished }),
    ).toEqual(newerOfficial);

    const failed = { checkedAt, windows: [], unavailable: { reason: "probeFailed" as const } };
    expect(resolveUsageLimitsAfterProbe({ published: displayOnlyPublished, probed: failed })).toBe(
      displayOnlyPublished,
    );

    const magpieProbed = {
      checkedAt: "2026-09-03T12:00:00.000Z",
      windows: [{ ...session, usedPercent: 0 }],
      displayOnly: true as const,
    };
    expect(
      resolveUsageLimitsAfterProbe({
        published: displayOnlyPublished,
        probed: magpieProbed,
      })?.displayOnly,
    ).toBe(true);
  });
});
