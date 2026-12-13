import { describe, expect, it } from "vite-plus/test";

import { readWorkflowAnswerFields, workflowAskFormFields } from "./workflowLaunchPayload";

const schema = {
  type: "object",
  properties: {
    choice: { type: "string" },
    reason: { type: "string" },
    answeredBy: { type: "string" },
    note: { type: "string", description: "Why" },
    count: { anyOf: [{ type: "integer" }, { type: "null" }] },
    mode: { anyOf: [{ type: "string", enum: ["fast", "slow"] }, { type: "null" }] },
  },
  required: ["choice", "note"],
};

describe("workflowAskFormFields", () => {
  it("asks for the extra fields and leaves the choice, the reason, and the server stamp", () => {
    expect(workflowAskFormFields(schema).map((field) => field.name)).toEqual([
      "note",
      "count",
      "mode",
    ]);
    expect(workflowAskFormFields(schema).find((field) => field.name === "note")).toMatchObject({
      required: true,
      description: "Why",
    });
    expect(workflowAskFormFields({ type: "string" })).toEqual([]);
  });
});

describe("readWorkflowAnswerFields", () => {
  it("coerces the extra fields and skips a blank optional one", () => {
    expect(readWorkflowAnswerFields(schema, { note: "ship it", count: "2", mode: "" })).toEqual({
      ok: true,
      fields: { note: "ship it", count: 2 },
    });
  });

  it("refuses a missing required field and a value the enum does not list", () => {
    expect(readWorkflowAnswerFields(schema, {})).toMatchObject({ ok: false });
    expect(readWorkflowAnswerFields(schema, { note: "ship it", mode: "maybe" })).toMatchObject({
      ok: false,
    });
  });

  it("sends nothing when the schema describes no extra field", () => {
    expect(
      readWorkflowAnswerFields(
        { type: "object", properties: { choice: { type: "string" } }, required: ["choice"] },
        {},
      ),
    ).toEqual({ ok: true, fields: undefined });
  });
});
