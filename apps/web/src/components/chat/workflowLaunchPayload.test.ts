import { describe, expect, it } from "vite-plus/test";

import { buildWorkflowLaunchPayload, readWorkflowLaunchForm } from "./workflowLaunchPayload";

const draft = (fields?: Record<string, string>, json?: string) => ({
  workflow: "review",
  ...(fields ? { fields } : {}),
  ...(json === undefined ? {} : { json }),
});

const build = (
  payloadSchema: unknown,
  input: {
    readonly text?: string;
    readonly fields?: Record<string, string>;
    readonly json?: string;
    readonly workspaceCwd?: string | null;
  } = {},
) =>
  buildWorkflowLaunchPayload({
    draft: draft(input.fields, input.json),
    payloadSchema: payloadSchema as never,
    text: input.text ?? "",
    workspaceCwd: input.workspaceCwd === undefined ? "/repo" : input.workspaceCwd,
    threadId: "thread-1",
  });

describe("readWorkflowLaunchForm", () => {
  it("reads a schema's properties as fields, with the composer text on the first task field", () => {
    const form = readWorkflowLaunchForm({
      type: "object",
      properties: {
        task: { type: "string" },
        project: { anyOf: [{ type: "string" }, { type: "null" }] },
        threadId: { type: "string" },
        mode: { anyOf: [{ type: "string", enum: ["fast", "slow"] }, { type: "null" }] },
        count: { anyOf: [{ type: "integer" }, { type: "null" }] },
      },
      required: ["task"],
    } as never);
    expect(form).toEqual({
      kind: "form",
      fields: [
        {
          name: "task",
          description: null,
          required: true,
          kind: "string",
          options: [],
          primary: true,
          context: null,
        },
        {
          name: "project",
          description: null,
          required: false,
          kind: "string",
          options: [],
          primary: false,
          context: "project",
        },
        {
          name: "threadId",
          description: null,
          required: false,
          kind: "string",
          options: [],
          primary: false,
          context: "thread",
        },
        {
          name: "mode",
          description: null,
          required: false,
          kind: "enum",
          options: ["fast", "slow"],
          primary: false,
          context: null,
        },
        {
          name: "count",
          description: null,
          required: false,
          kind: "integer",
          options: [],
          primary: false,
          context: null,
        },
      ],
    });
  });

  it("falls back to raw for a payload the server does not describe", () => {
    expect(readWorkflowLaunchForm(undefined)).toEqual({ kind: "raw" });
    expect(readWorkflowLaunchForm({ type: "string" } as never)).toEqual({ kind: "raw" });
  });
});

describe("buildWorkflowLaunchPayload", () => {
  it("puts the composer text, the project folder and the thread id where the schema names them", () => {
    const result = build(
      {
        type: "object",
        properties: {
          task: { type: "string" },
          project: { anyOf: [{ type: "string" }, { type: "null" }] },
          threadId: { anyOf: [{ type: "string" }, { type: "null" }] },
          mode: { anyOf: [{ type: "string", enum: ["fast", "slow"] }, { type: "null" }] },
        },
        required: ["task"],
      },
      { text: "review the diff", fields: { mode: "fast" } },
    );
    expect(result).toEqual({
      ok: true,
      input: {
        task: "review the diff",
        project: "/repo",
        threadId: "thread-1",
        mode: "fast",
      },
    });
  });

  it("refuses a required field left empty and keeps the reason", () => {
    expect(
      build(
        {
          type: "object",
          properties: { task: { type: "string" }, branch: { type: "string" } },
          required: ["task", "branch"],
        },
        { text: "do it" },
      ),
    ).toEqual({ ok: false, reason: '"branch" needs a value.' });
    expect(
      build(
        { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
        { text: "   " },
      ),
    ).toEqual({ ok: false, reason: "Write what the workflow should do in the composer." });
  });

  it("types numbers, integers, booleans and enums, and refuses what they are not", () => {
    const schema = {
      type: "object",
      properties: {
        count: { type: "number" },
        rounds: { type: "integer" },
        draft: { type: "boolean" },
        mode: { type: "string", enum: ["fast", "slow"] },
      },
    };
    expect(
      build(schema, { fields: { count: "1.5", rounds: "2", draft: "true", mode: "slow" } }),
    ).toEqual({ ok: true, input: { count: 1.5, rounds: 2, draft: true, mode: "slow" } });
    expect(build(schema, { fields: { rounds: "1.5" } })).toEqual({
      ok: false,
      reason: '"rounds" needs a whole number.',
    });
    expect(build(schema, { fields: { draft: "yes" } })).toEqual({
      ok: false,
      reason: '"draft" takes true or false.',
    });
    expect(build(schema, { fields: { mode: "medium" } })).toEqual({
      ok: false,
      reason: '"mode" takes one of fast, slow.',
    });
  });

  it("refuses a required nested value the form cannot take", () => {
    expect(
      build({
        type: "object",
        properties: {
          task: { type: "string" },
          options: { type: "object", properties: { deep: { type: "string" } } },
        },
        required: ["task", "options"],
      }),
    ).toEqual({
      ok: false,
      reason:
        '"options" needs a value this form cannot take. Fill in the JSON payload, or start the workflow from the Workflows page.',
    });
  });

  it("takes the whole payload from the JSON box when it is filled in", () => {
    expect(
      build(
        { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
        { text: "ignored", json: '{"task":"from json","extra":1}' },
      ),
    ).toEqual({ ok: true, input: { task: "from json", extra: 1 } });
    expect(build({ type: "object", properties: {} }, { json: "[1]" })).toEqual({
      ok: false,
      reason: "The workflow payload must be a JSON object.",
    });
    expect(build({ type: "object", properties: {} }, { json: "{" })).toEqual({
      ok: false,
      reason: "The workflow payload is not valid JSON.",
    });
  });

  it("never guesses a field name for a server without a payload schema", () => {
    expect(build(undefined, { text: "" })).toEqual({ ok: true, input: {} });
    expect(build(undefined, { text: '{"task":"from text"}' })).toEqual({
      ok: true,
      input: { task: "from text" },
    });
    expect(build(undefined, { text: "just words" })).toEqual({
      ok: false,
      reason:
        "This server does not describe what this workflow takes. Write the payload as JSON, or start it from the Workflows page.",
    });
  });
});

describe("buildWorkflowLaunchPayload context and unions", () => {
  it("leaves a property the form cannot type out of the form, and sends it from JSON only", () => {
    const schema = {
      type: "object",
      properties: {
        task: { type: "string" },
        target: { anyOf: [{ type: "string" }, { type: "number" }] },
      },
      required: ["task"],
    };
    expect(readWorkflowLaunchForm(schema as never)).toEqual({
      kind: "form",
      fields: [
        {
          name: "task",
          description: null,
          required: true,
          kind: "string",
          options: [],
          primary: true,
          context: null,
        },
      ],
    });
    expect(build(schema, { text: "go" })).toEqual({ ok: true, input: { task: "go" } });
    expect(build(schema, { text: "go", json: '{"task":"go","target":3}' })).toEqual({
      ok: true,
      input: { task: "go", target: 3 },
    });
  });

  it("refuses a required union the form cannot fill", () => {
    expect(
      build(
        {
          type: "object",
          properties: {
            task: { type: "string" },
            target: { anyOf: [{ type: "string" }, { type: "number" }] },
          },
          required: ["task", "target"],
        },
        { text: "go" },
      ),
    ).toEqual({
      ok: false,
      reason:
        '"target" needs a value this form cannot take. Fill in the JSON payload, or start the workflow from the Workflows page.',
    });
  });

  it("refuses a required project field when the thread has no folder", () => {
    expect(
      build(
        {
          type: "object",
          properties: { task: { type: "string" }, cwd: { type: "string" } },
          required: ["task", "cwd"],
        },
        { text: "go", workspaceCwd: null },
      ),
    ).toEqual({ ok: false, reason: '"cwd" needs this thread\'s project folder.' });
  });
});
