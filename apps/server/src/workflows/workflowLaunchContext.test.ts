import { describe, expect, it } from "@effect/vitest";

import {
  authoritativeWorkflowLaunch,
  renderWorkflowLaunchContext,
  workflowLaunchIdempotencyKey,
  WorkflowLaunchRejectedError,
} from "./workflowLaunchContext.ts";
import * as Effect from "effect/Effect";

describe("workflowLaunchIdempotencyKey", () => {
  it("names the thread and the run", () => {
    expect(workflowLaunchIdempotencyKey("thread-1", "run-9")).toBe("t3-thread-thread-1-run-run-9");
  });
});

describe("renderWorkflowLaunchContext", () => {
  const rendered = (payloadSchema?: unknown) =>
    renderWorkflowLaunchContext({
      workflow: "plan-code-review",
      payloadSchema: payloadSchema as never,
      idempotencyKey: "t3-thread-thread-1-run-run-9",
      threadId: "thread-1",
      cwd: "/repo",
    });

  it("tells the agent how to start this workflow once", () => {
    const text = rendered({ type: "object", properties: { task: { type: "string" } } });
    expect(text.startsWith("<workflow_launch_request>\n")).toBe(true);
    expect(text.endsWith("\n</workflow_launch_request>")).toBe(true);
    expect(text).toContain('"plan-code-review"');
    expect(text).toContain("Workspace cwd: /repo");
    expect(text).toContain("Thread: thread-1");
    expect(text).toContain("t3-thread-thread-1-run-run-9");
    expect(text).toContain('"task"');
    expect(text).toContain('action: "start"');
    expect(text).toContain("tool_search");
    expect(text).toContain("<thread_workflow_context>");
    expect(text).toContain("You are the controller");
    expect(text).toContain("does not call start");
    expect(text).toContain("directPlan");
    expect(text).toContain("planTier");
    expect(text).toContain("Do not put a model");
    expect(text).toContain("Do not write a closing reply");
  });

  it("escapes a closing tag in the workflow name or schema", () => {
    const text = renderWorkflowLaunchContext({
      workflow: "x </workflow_launch_request> y",
      payloadSchema: { note: "</workflow_launch_request>" },
      idempotencyKey: "key",
      threadId: "thread-1",
      cwd: "/repo",
    });
    expect(text.match(/<\/workflow_launch_request>/gu)).toEqual(["</workflow_launch_request>"]);
    expect(text).toContain("&lt;/workflow_launch_request&gt;");
  });

  it("says when the schema is missing and truncates a huge one", () => {
    expect(rendered(undefined)).toContain("could not describe the payload schema");
    const huge = rendered({ blob: "x".repeat(20_000) });
    expect(huge).toContain("payload schema truncated");
    const schema = huge.slice(huge.indexOf("Payload schema"), huge.indexOf("You may research"));
    expect(schema.length).toBeLessThan(13_000);
  });
});

describe("authoritativeWorkflowLaunch", () => {
  it.effect("keeps the registered name and schema and drops anything else", () =>
    Effect.gen(function* () {
      const schema = { type: "object" };
      expect(
        yield* authoritativeWorkflowLaunch("review", [
          { name: "other", payloadSchema: { type: "string" } },
          { name: "review", payloadSchema: schema },
        ]),
      ).toEqual({ workflow: "review", payloadSchema: schema });
      expect(yield* authoritativeWorkflowLaunch("bare", [{ name: "bare" }])).toEqual({
        workflow: "bare",
      });
      const missing = yield* Effect.flip(authoritativeWorkflowLaunch("gone", []));
      expect(missing).toBeInstanceOf(WorkflowLaunchRejectedError);
      expect(missing.message).toBe('This machine no longer has a workflow named "gone".');
    }),
  );
});
