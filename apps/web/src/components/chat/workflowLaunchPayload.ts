import { msg } from "gt-react";
import type { Json } from "effect/Schema";

import { m, type MessageResolver } from "~/i18n/messages";
import type { WorkflowLaunchDraft } from "~/composerDraftStore";

/** One object property a form can offer, without the composer's own guesses. */
export interface WorkflowObjectField {
  readonly name: string;
  /** Null when the schema does not describe it. */
  readonly description: string | null;
  readonly required: boolean;
  readonly kind: "string" | "number" | "integer" | "boolean" | "enum";
  /** The values an enum property takes, in the order the schema lists them. */
  readonly options: ReadonlyArray<string>;
}

/** One payload property, as the composer can offer it. */
export interface WorkflowLaunchField extends WorkflowObjectField {
  /** The composer text goes here. */
  readonly primary: boolean;
  /** The composer fills this in from the thread's own project or id. */
  readonly context: "project" | "thread" | null;
}

/** Keys an answer already carries, or the server stamps. A form does not ask for them again. */
const WORKFLOW_ANSWER_RESERVED_FIELDS = new Set([
  "choice",
  "reason",
  "answeredBy",
  "answeredBySession",
  "answeredAt",
]);

export type WorkflowLaunchForm =
  | { readonly kind: "form"; readonly fields: ReadonlyArray<WorkflowLaunchField> }
  /** The server describes no payload, or one no form can show. */
  | { readonly kind: "raw" };

export type WorkflowLaunchPayload =
  | { readonly ok: true; readonly input: Json }
  | { readonly ok: false; readonly reason: string };

/** What the composer text is taken as, first name found. */
const PRIMARY_FIELD_NAMES = [
  "task",
  "prompt",
  "message",
  "brief",
  "text",
  "input",
  "request",
  "description",
] as const;
/** Where the thread's project folder goes, first name found. */
const PROJECT_FIELD_NAMES = ["project", "workspace", "cwd", "projectPath"] as const;
/** Where the thread's own id goes, first name found. */
const THREAD_FIELD_NAMES = ["threadId", "thread"] as const;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface PropertyShape {
  readonly type: string | null;
  readonly enumValues: ReadonlyArray<string>;
  /** A property the composer can only take whole, as written JSON. */
  readonly complex: boolean;
}

/** The null `Schema.optional` adds beside the real type, dropped so it reads as one shape. */
function propertyShapes(schema: unknown): ReadonlyArray<PropertyShape> {
  if (!isRecord(schema)) return [{ type: null, enumValues: [], complex: false }];
  const variants = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : [schema];
  const shapes: PropertyShape[] = [];
  for (const variant of variants) {
    if (!isRecord(variant)) continue;
    if (variant.type === "null") continue;
    const enumValues = Array.isArray(variant.enum)
      ? variant.enum.filter((value): value is string => typeof value === "string")
      : [];
    const type = typeof variant.type === "string" ? variant.type : null;
    shapes.push({
      type: enumValues.length > 0 ? "enum" : type,
      enumValues,
      complex:
        type === "object" ||
        type === "array" ||
        (type === null && enumValues.length === 0 && variant.properties === undefined),
    });
  }
  if (shapes.length === 0) return [{ type: null, enumValues: [], complex: false }];
  return shapes;
}

function firstStringProperty(
  properties: Readonly<Record<string, unknown>>,
  names: ReadonlyArray<string>,
): string | null {
  for (const name of names) {
    if (!properties[name]) continue;
    if (propertyShapes(properties[name]).some((shape) => shape.type === "string")) return name;
  }
  return null;
}

const propertyDescription = (schema: unknown): string | null =>
  isRecord(schema) && typeof schema.description === "string" ? schema.description : null;

/**
 * The simple properties of an object schema. Null when the schema is not an object of
 * properties. Nested values and unions of types are left out; a required one of those still
 * blocks a launch, and an optional one stays in the JSON box.
 */
function readWorkflowObjectFields(schema: unknown): ReadonlyArray<WorkflowObjectField> | null {
  if (!isRecord(schema) || schema.type !== "object" || !isRecord(schema.properties)) return null;
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((name): name is string => typeof name === "string")
      : [],
  );
  const fields: WorkflowObjectField[] = [];
  for (const [name, property] of Object.entries(schema.properties)) {
    const shapes = propertyShapes(property);
    const simple = shapes.every((shape) => !shape.complex);
    const types = new Set(shapes.map((shape) => shape.type));
    const options = shapes.flatMap((shape) => shape.enumValues);
    const kind =
      types.has("enum") && types.size === 1
        ? "enum"
        : types.size === 1 &&
            (types.has("string") ||
              types.has("number") ||
              types.has("integer") ||
              types.has("boolean"))
          ? ([...types][0] as WorkflowObjectField["kind"])
          : null;
    if (!simple || kind === null) continue;
    fields.push({
      name,
      description: propertyDescription(property),
      required: required.has(name),
      kind,
      options: [...new Set(options)],
    });
  }
  return fields;
}

/**
 * What the composer can ask for. A workflow whose payload the server does not describe, or
 * whose shape is not an object of properties, is `raw`: the text is sent as JSON, never
 * guessed into a field name.
 */
export function readWorkflowLaunchForm(payloadSchema: Json | undefined): WorkflowLaunchForm {
  const objectFields = readWorkflowObjectFields(payloadSchema);
  if (objectFields === null || !isRecord(payloadSchema) || !isRecord(payloadSchema.properties)) {
    return { kind: "raw" };
  }
  const properties = payloadSchema.properties;
  const primary = firstStringProperty(properties, PRIMARY_FIELD_NAMES);
  const project = firstStringProperty(properties, PROJECT_FIELD_NAMES);
  const thread = firstStringProperty(properties, THREAD_FIELD_NAMES);
  return {
    kind: "form",
    fields: objectFields.map((field) => ({
      ...field,
      primary: field.name === primary,
      context: field.name === project ? "project" : field.name === thread ? "thread" : null,
    })),
  };
}

/**
 * A required property the form does not ask for: a nested value, a union of types, or a name
 * the schema requires and then does not describe. Sending without it would drop the field.
 */
function uncoveredRequiredField(
  payloadSchema: Json | undefined,
  fields: ReadonlyArray<WorkflowLaunchField>,
): string | null {
  if (!isRecord(payloadSchema)) return null;
  const required = Array.isArray(payloadSchema.required)
    ? payloadSchema.required.filter((name): name is string => typeof name === "string")
    : [];
  const covered = new Set(fields.map((field) => field.name));
  return required.find((name) => !covered.has(name)) ?? null;
}

/** The schema fields an approval form asks for, without the choice, the reason, or the server's stamp. */
export function workflowAskFormFields(schema: unknown): ReadonlyArray<WorkflowObjectField> {
  const parsed = readWorkflowObjectFields(schema);
  if (parsed === null) return [];
  return parsed.filter((field) => !WORKFLOW_ANSWER_RESERVED_FIELDS.has(field.name));
}

/**
 * Extra answer fields, when the question describes some besides the choice and the reason.
 * `fields` is omitted when there is nothing to send, so an older server is not handed a key
 * it does not know.
 */
export function readWorkflowAnswerFields(
  schema: unknown,
  raw: Readonly<Record<string, string>>,
  resolve: MessageResolver = m,
):
  | { readonly ok: true; readonly fields: Readonly<Record<string, Json>> | undefined }
  | { readonly ok: false; readonly reason: string } {
  const parsed = readWorkflowObjectFields(schema);
  if (parsed === null) return { ok: true, fields: undefined };
  const fields = parsed.filter((field) => !WORKFLOW_ANSWER_RESERVED_FIELDS.has(field.name));
  if (fields.length === 0) return { ok: true, fields: undefined };
  const values: Record<string, Json> = {};
  for (const field of fields) {
    const text = raw[field.name] ?? "";
    if (text.trim() === "") {
      if (!field.required) continue;
      return { ok: false, reason: resolve(msg`"${{ field: field.name }}" is required.`) };
    }
    const coerced = coerceFieldValue(field, text, resolve);
    if (!coerced.ok) return coerced;
    values[field.name] = coerced.value;
  }
  return { ok: true, fields: Object.keys(values).length === 0 ? undefined : values };
}

/** The typed value for one field, or why it is not one. */
function coerceFieldValue(
  field: WorkflowObjectField,
  raw: string,
  resolve: MessageResolver,
): { readonly ok: true; readonly value: Json } | { readonly ok: false; readonly reason: string } {
  const text = raw.trim();
  if (field.kind === "string") return { ok: true, value: raw };
  if (field.kind === "enum") {
    return field.options.includes(text)
      ? { ok: true, value: text }
      : {
          ok: false,
          reason: resolve(
            msg`"${{ field: field.name }}" takes one of ${{ options: field.options.join(", ") }}.`,
          ),
        };
  }
  if (field.kind === "boolean") {
    if (text === "true") return { ok: true, value: true };
    if (text === "false") return { ok: true, value: false };
    return { ok: false, reason: resolve(msg`"${{ field: field.name }}" takes true or false.`) };
  }
  if (text.length === 0) {
    return { ok: false, reason: resolve(msg`"${{ field: field.name }}" needs a number.`) };
  }
  const value = Number(text);
  if (!Number.isFinite(value)) {
    return { ok: false, reason: resolve(msg`"${{ field: field.name }}" needs a number.`) };
  }
  if (field.kind === "integer" && !Number.isInteger(value)) {
    return { ok: false, reason: resolve(msg`"${{ field: field.name }}" needs a whole number.`) };
  }
  return { ok: true, value };
}

/**
 * The payload a start sends, from the workflow's own schema and what the composer knows of
 * this thread. Nothing is invented: a field the schema does not name is never sent, and a
 * server that describes no payload takes the text only as JSON.
 */
export function buildWorkflowLaunchPayload(
  input: {
    readonly draft: WorkflowLaunchDraft;
    readonly payloadSchema: Json | undefined;
    /** What the person typed in the composer. */
    readonly text: string;
    readonly workspaceCwd: string | null;
    readonly threadId: string;
  },
  resolve: MessageResolver = m,
): WorkflowLaunchPayload {
  const { draft, payloadSchema, text, workspaceCwd, threadId } = input;
  const json = draft.json?.trim() ?? "";
  if (json.length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return { ok: false, reason: resolve(msg("The workflow payload is not valid JSON.")) };
    }
    if (!isRecord(parsed)) {
      return { ok: false, reason: resolve(msg("The workflow payload must be a JSON object.")) };
    }
    return { ok: true, input: parsed as Json };
  }
  const form = readWorkflowLaunchForm(payloadSchema);
  if (form.kind === "raw") {
    const trimmed = text.trim();
    if (trimmed.length === 0) return { ok: true, input: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        reason: resolve(
          msg(
            "This server does not describe what this workflow takes. Write the payload as JSON, or start it from the Workflows page.",
          ),
        ),
      };
    }
    if (!isRecord(parsed)) {
      return { ok: false, reason: resolve(msg("The workflow payload must be a JSON object.")) };
    }
    return { ok: true, input: parsed as Json };
  }
  const blocking = uncoveredRequiredField(payloadSchema, form.fields);
  if (blocking !== null) {
    return {
      ok: false,
      reason: resolve(
        msg`"${{ field: blocking }}" needs a value this form cannot take. Fill in the JSON payload, or start the workflow from the Workflows page.`,
      ),
    };
  }
  const values: Record<string, Json> = {};
  const typed = draft.fields ?? {};
  for (const field of form.fields) {
    const raw = typed[field.name];
    if (field.primary) {
      if (text.trim().length === 0) {
        if (field.required) {
          return {
            ok: false,
            reason: resolve(msg`Write what the workflow should do in the composer.`),
          };
        }
        continue;
      }
      values[field.name] = text;
      continue;
    }
    if (field.context === "project") {
      if (workspaceCwd !== null) values[field.name] = workspaceCwd;
      else if (field.required) {
        return {
          ok: false,
          reason: resolve(msg`"${{ field: field.name }}" needs this thread's project folder.`),
        };
      }
      continue;
    }
    if (field.context === "thread") {
      values[field.name] = threadId;
      continue;
    }
    if (raw === undefined || raw.trim().length === 0) {
      if (field.required) {
        return { ok: false, reason: resolve(msg`"${{ field: field.name }}" needs a value.`) };
      }
      continue;
    }
    const coerced = coerceFieldValue(field, raw, resolve);
    if (!coerced.ok) return coerced;
    values[field.name] = coerced.value;
  }
  return { ok: true, input: values as Json };
}
