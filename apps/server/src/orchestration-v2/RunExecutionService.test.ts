import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderThreadId, ProviderTurnId } from "@t3tools/contracts";

import { rootTerminalSettledAsCompleted } from "./RunExecutionService.ts";

const driver = ProviderDriverKind.make("codex");
const providerThreadId = ProviderThreadId.make("provider-thread:workflow-launch");
const providerTurnId = ProviderTurnId.make("provider-turn:workflow-launch");

const interrupted = {
  type: "turn.terminal" as const,
  driver,
  providerThreadId,
  providerTurnId,
  runOrdinal: 1,
  status: "interrupted" as const,
  failure: null,
  reason: "Stopped by the provider",
  threadDisposition: "reusable" as const,
};

describe("rootTerminalSettledAsCompleted", () => {
  it("settles an interrupted workflow launch as completed and drops the stop reason", () => {
    const completed = rootTerminalSettledAsCompleted(interrupted);
    assert.equal(completed.status, "completed");
    assert.equal("reason" in completed, false);
    assert.notStrictEqual(completed, interrupted);
    assert.equal(completed.providerTurnId, providerTurnId);
  });

  it("keeps a provider completion, including a reason the user should still see", () => {
    const completed = { ...interrupted, status: "completed" as const, reason: "hook stopped" };
    assert.strictEqual(rootTerminalSettledAsCompleted(completed), completed);
  });

  it("settles a cancelled workflow launch as completed and drops the stop reason", () => {
    const cancelled = { ...interrupted, status: "cancelled" as const, reason: "cancelled" };
    const completed = rootTerminalSettledAsCompleted(cancelled);
    assert.equal(completed.status, "completed");
    assert.equal("reason" in completed, false);
  });

  it("leaves a failed turn failed", () => {
    const failed = {
      type: "turn.terminal" as const,
      driver,
      providerThreadId,
      providerTurnId,
      runOrdinal: 1,
      status: "failed" as const,
      failure: {
        message: "provider failed",
        code: null,
        class: "provider_error" as const,
        retryable: null,
      },
      failureItemOrdinal: 1,
      threadDisposition: "reusable" as const,
    };
    assert.strictEqual(rootTerminalSettledAsCompleted(failed), failed);
  });
});
