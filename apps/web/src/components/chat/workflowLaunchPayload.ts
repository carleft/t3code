import { msg } from "gt-react";
import type { Json } from "effect/Schema";

import { m, type MessageResolver } from "~/i18n/messages";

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

/** Keys an answer already carries, or the server stamps. A form does not ask for them again. */
const WORKFLOW_ANSWER_RESERVED_FIELDS = new Set([
  "choice",
  "reason",
  "answeredBy",
  "answeredBySession",
  "answeredAt",
]);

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

const propertyDescription = (schema: unknown): string | null =>
  isRecord(schema) && typeof schema.description === "string" ? schema.description : null;

/**
 * The simple properties of an object schema. Null when the schema is not an object of
 * properties. Nested values and unions of types are left out.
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
