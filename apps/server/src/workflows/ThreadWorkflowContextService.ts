// What a turn in a thread is told of the durable workflow runs about that thread. It reads the
// engine's own rows and nothing else, so it needs neither the engine nor its runtime, and a
// server with workflows off or unimported still builds it.
import type { ThreadId } from "@t3tools/contracts";
import { graphemeCutIndex } from "@t3tools/shared/String";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

/** The whole block stays within this, so a run's history can never crowd out the turn itself. */
const MAX_CHARS = 4_000;
const RUNS_KEPT = 3;
const STEPS_KEPT = 6;
const TEXT_KEPT = 240;
/** Keys an answer and the server's stamp own; a form asks for nothing else. */
const RESERVED_KEYS: ReadonlySet<string> = new Set([
  "choice",
  "reason",
  "answeredBy",
  "answeredBySession",
  "answeredAt",
]);

interface RunRow {
  readonly run_id: string;
  readonly workflow: string;
  readonly title: string;
  readonly status: string;
  readonly detail: string | null;
  readonly result_json: string | null;
  readonly started_at: string;
  readonly updated_at: string;
  readonly ended_at: string | null;
}

interface StepRow {
  readonly run_id: string;
  readonly name: string;
  readonly kind: string;
  readonly status: string;
  readonly detail: string | null;
  readonly thread_id: string | null;
  readonly environment_id: string | null;
  readonly said: string | null;
  readonly result_json: string | null;
  readonly started_at: string;
  readonly ended_at: string | null;
}

interface WaitRow {
  readonly run_id: string;
  readonly name: string;
  readonly request_json: string | null;
  readonly schema_json: string | null;
  readonly opened_at: string;
}

const OPEN = "<thread_workflow_context>";
const CLOSE = "</thread_workflow_context>";
const INTRO =
  "Read-only snapshot of the durable workflow runs about this thread, as of this turn. A run keeps moving while you answer.";
const GUIDANCE = [
  "How to use it:",
  '- Answer a question about this workflow from this snapshot. For the detail behind a step, read its agent thread with t3_thread_read({threadId:"<step threadId>",view:"activity"}).',
  "- The person answers an open question in the approval card in this conversation. Draft the choice and the reason for them, and leave the answer to them.",
  "- When Workflows is on, you are the controller: research read-only, judge simple or complex, and clarify with the person before any start. t3_workflow can list and read these runs. If it is not listed yet, load it with tool_search or ToolSearch. Start a run only when this turn includes a workflow_launch_request, the plan is clear, and the person wants the work to begin. Pass the plan and its tier, never a model or agent id. If that workflow already has a run in progress, answer from this snapshot and do not start another.",
  '- Call signal, resume, or cancel only when the person clearly asks and this thread is allowed to. Otherwise use the CLI: t3 workflow signal --run <runId> --wait <name> \'{"choice":"..."}\', or t3 workflow resume --run <runId>, or t3 workflow cancel --run <runId>.',
].join("\n");

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJson = (text: string | null | undefined): unknown => {
  if (text === null || text === undefined || text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

const oneLine = (text: string): string =>
  text
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/<\/?thread_workflow_context>/giu, (tag) =>
      tag.replace("<", "&lt;").replace(">", "&gt;"),
    );

const cut = (text: string, max: number): string => {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  // The ellipsis takes one unit, so the kept text stays inside `max` with it.
  const limit = max - 1;
  const characters = Array.from(text);
  let end = 0;
  let units = 0;
  for (const character of characters) {
    if (units + character.length > limit) break;
    units += character.length;
    end += 1;
  }
  return `${characters.slice(0, graphemeCutIndex(characters, end)).join("")}…`;
};

const durationText = (startedAt: string, endedAt: string | null): string => {
  if (endedAt === null) return "";
  const from = Date.parse(startedAt);
  const to = Date.parse(endedAt);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return "";
  const seconds = Math.round((to - from) / 1000);
  if (seconds < 60) return `, ${seconds}s`;
  if (seconds < 3_600) return `, ${Math.round(seconds / 60)}m`;
  return `, ${(seconds / 3_600).toFixed(1)}h`;
};

const resultText = (json: string | null): string => {
  const parsed = parseJson(json);
  if (parsed === undefined) return json === null ? "" : oneLine(json);
  if (typeof parsed === "string") return oneLine(parsed);
  if (isRecord(parsed)) {
    const choice = parsed.choice;
    if (typeof choice === "string") {
      const reason = typeof parsed.reason === "string" ? oneLine(parsed.reason) : "";
      const by = typeof parsed.answeredBy === "string" ? oneLine(parsed.answeredBy) : "";
      return oneLine(
        `answered "${choice}"${reason === "" ? "" : `: ${reason}`}${by === "" ? "" : ` (by ${by})`}`,
      );
    }
    const withdrawn = parsed.withdrawn;
    if (isRecord(withdrawn)) {
      const by = typeof withdrawn.by === "string" ? oneLine(withdrawn.by) : "";
      const reason = typeof withdrawn.reason === "string" ? oneLine(withdrawn.reason) : "";
      return oneLine(
        `withdrawn${by === "" ? "" : ` by ${by}`}${reason === "" ? "" : `: ${reason}`}`,
      );
    }
  }
  return oneLine(JSON.stringify(parsed));
};

const stepLine = (step: StepRow): string => {
  const head = [
    `- ${step.name} [${step.kind}/${step.status}${durationText(step.started_at, step.ended_at)}]`,
    step.thread_id === null
      ? ""
      : step.environment_id === null
        ? `thread ${step.thread_id}`
        : `thread ${step.thread_id} in environment ${step.environment_id}`,
  ]
    .filter((part) => part !== "")
    .join(" ");
  const said = step.said === null ? "" : cut(oneLine(step.said), TEXT_KEPT);
  const result = said === "" ? cut(resultText(step.result_json), TEXT_KEPT) : "";
  const detail =
    step.detail === null || step.status !== "failed" ? "" : cut(oneLine(step.detail), TEXT_KEPT);
  const text = [said, result, detail].filter((part) => part !== "").join(" | ");
  return text === "" ? head : `${head}: ${text}`;
};

const byStartedAt = (left: StepRow, right: StepRow) =>
  left.started_at === right.started_at ? 0 : left.started_at < right.started_at ? -1 : 1;

/** What is running now, and the last few steps before it, in the order they started. */
const keptSteps = (steps: ReadonlyArray<StepRow>): ReadonlyArray<StepRow> => {
  const ordered = [...steps].toSorted(byStartedAt);
  const kept = new Set([
    ...ordered.filter((step) => step.status === "running"),
    ...ordered.slice(-STEPS_KEPT),
  ]);
  return ordered.filter((step) => kept.has(step));
};

const choiceText = (choices: unknown, details: unknown): string => {
  if (!Array.isArray(choices)) return "";
  const parts = choices
    .filter((choice): choice is string => typeof choice === "string")
    .map((value) => {
      const detail = Array.isArray(details)
        ? details.find((entry) => isRecord(entry) && entry.value === value)
        : undefined;
      const record = isRecord(detail) ? detail : undefined;
      const description =
        typeof record?.description === "string" ? oneLine(record.description) : "";
      return `"${value}"${record?.requireReason === true ? " (reason required)" : ""}${
        description === "" ? "" : `: ${description}`
      }`;
    });
  return parts.length === 0 ? "" : `    choices: ${parts.join("; ")}`;
};

const linkText = (links: unknown): string => {
  if (!Array.isArray(links)) return "";
  const parts = links.flatMap((link) => {
    if (!isRecord(link)) return [];
    const label = typeof link.label === "string" ? oneLine(link.label) : "";
    const url = typeof link.url === "string" ? oneLine(link.url) : "";
    return label !== "" && /^https?:\/\//u.test(url) ? [`${label} ${url}`] : [];
  });
  return parts.length === 0 ? "" : `    links: ${parts.join("; ")}`;
};

const propertiesOf = (
  variant: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> => (isRecord(variant.properties) ? variant.properties : {});

const objectVariants = (schema: unknown): ReadonlyArray<Readonly<Record<string, unknown>>> => {
  if (!isRecord(schema)) return [];
  const union = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : [schema];
  return union.filter(
    (variant): variant is Readonly<Record<string, unknown>> =>
      isRecord(variant) && isRecord(variant.properties),
  );
};

/** What a question takes besides the choice and the reason, which the engine's schema knows. */
const extraFieldsText = (schemaJson: string | null): string => {
  const variants = objectVariants(parseJson(schemaJson));
  const names = [
    ...new Set(
      variants
        .flatMap((variant) => Object.keys(propertiesOf(variant)))
        .filter((name) => !RESERVED_KEYS.has(name)),
    ),
  ];
  if (names.length === 0) return "";
  const parts = names.map((name) => {
    const property = variants
      .map((variant) => propertiesOf(variant)[name])
      .find((value) => value !== undefined);
    const type = !isRecord(property)
      ? "value"
      : typeof property.type === "string"
        ? property.type
        : Array.isArray(property.enum)
          ? "enum"
          : "value";
    const required = variants.every(
      (variant) => Array.isArray(variant.required) && variant.required.includes(name),
    );
    return `${name} (${type}${required ? ", required" : ""})`;
  });
  return `    extra fields: ${parts.join(", ")}`;
};

const questionLines = (wait: WaitRow): ReadonlyArray<string> => {
  const lines = [`  open question "${wait.name}" (asked ${wait.opened_at}):`];
  const request = parseJson(wait.request_json);
  if (isRecord(request)) {
    const title = typeof request.title === "string" ? oneLine(request.title) : "";
    if (title !== "") lines.push(`    title: ${cut(title, TEXT_KEPT)}`);
    const data = isRecord(request.data) ? request.data : undefined;
    const body = typeof data?.body === "string" ? oneLine(data.body) : "";
    if (body !== "") lines.push(`    body: ${cut(body, TEXT_KEPT)}`);
    const choices = choiceText(request.choices, request.choiceDetails);
    if (choices !== "") lines.push(choices);
    const links = linkText(request.links);
    if (links !== "") lines.push(links);
  }
  const extra = extraFieldsText(wait.schema_json);
  if (extra !== "") lines.push(extra);
  return lines;
};

const runLines = (
  run: RunRow,
  steps: ReadonlyArray<StepRow>,
  waits: ReadonlyArray<WaitRow>,
): string => {
  const lines = [
    `- run ${run.run_id} (workflow "${run.workflow}"): ${run.status}, started ${run.started_at}${
      run.ended_at === null ? "" : `, ended ${run.ended_at}`
    }`,
  ];
  const title = oneLine(run.title);
  if (title !== "") lines.push(`  title: ${cut(title, TEXT_KEPT)}`);
  const detail = run.detail === null ? "" : oneLine(run.detail);
  if (detail !== "") lines.push(`  detail: ${cut(detail, TEXT_KEPT)}`);
  const result = cut(resultText(run.result_json), TEXT_KEPT);
  if (result !== "") lines.push(`  result: ${result}`);
  for (const wait of waits) lines.push(...questionLines(wait));
  const kept = keptSteps(steps);
  if (kept.length > 0) {
    lines.push("  steps:");
    for (const step of kept) lines.push(`  ${stepLine(step)}`);
  }
  return lines.join("\n");
};

const render = (
  runs: ReadonlyArray<RunRow>,
  stepsByRun: ReadonlyMap<string, ReadonlyArray<StepRow>>,
  waitsByRun: ReadonlyMap<string, ReadonlyArray<WaitRow>>,
): string => {
  const fixed = [OPEN, INTRO, GUIDANCE, CLOSE].join("\n");
  if (fixed.length > MAX_CHARS) return cut(fixed, MAX_CHARS);
  const blocks = runs.map((run) =>
    runLines(run, stepsByRun.get(run.run_id) ?? [], waitsByRun.get(run.run_id) ?? []),
  );
  const room = MAX_CHARS - fixed.length - 4 - Math.max(0, blocks.length - 1) * 2;
  const perRun = Math.floor(room / Math.max(1, blocks.length));
  const body = blocks.map((block) => cut(block, perRun)).join("\n\n");
  const text = [OPEN, INTRO, body, GUIDANCE, CLOSE].filter((part) => part !== "").join("\n");
  return text.length <= MAX_CHARS ? text : cut(text, MAX_CHARS);
};

export class ThreadWorkflowContext extends Context.Service<
  ThreadWorkflowContext,
  {
    /**
     * What the agent of this thread is told of the runs about it, or an empty string for a
     * thread no run is about.
     */
    readonly buildForThread: (threadId: ThreadId) => Effect.Effect<string>;
  }
>()("t3/workflows/ThreadWorkflowContextService/ThreadWorkflowContext") {}

export const layer: Layer.Layer<ThreadWorkflowContext, never, SqlClient.SqlClient> = Layer.effect(
  ThreadWorkflowContext,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const buildForThread = Effect.fn("ThreadWorkflowContext.buildForThread")(function* (
      threadId: ThreadId,
    ) {
      return yield* Effect.gen(function* () {
        // A run that has not ended comes first, then the one that changed last.
        const runs = yield* sql<RunRow>`
          SELECT run_id, workflow, title, status, detail, result_json,
                 started_at, updated_at, ended_at
          FROM workflow_runs
          WHERE subject_kind = 'thread' AND subject_key = ${threadId}
          ORDER BY (ended_at IS NULL) DESC, updated_at DESC
          LIMIT ${RUNS_KEPT}
        `;
        if (runs.length === 0) return "";
        const runIds = runs.map((run) => run.run_id);
        const [steps, waits] = yield* Effect.all(
          [
            sql<StepRow>`
              SELECT run_id, name, kind, status, detail, thread_id, environment_id,
                     substr(said, 1, ${TEXT_KEPT * 2}) AS said,
                     result_json,
                     started_at, ended_at
              FROM workflow_steps
              WHERE ${sql.in("run_id", runIds)}
                AND (kind IN ('agent', 'ask') OR status = 'failed' OR said IS NOT NULL)
              ORDER BY started_at
            `,
            sql<WaitRow>`
              SELECT run_id, name, request_json, schema_json, opened_at
              FROM workflow_waits
              WHERE ${sql.in("run_id", runIds)}
                AND request_json IS NOT NULL AND signalled_at IS NULL
              ORDER BY opened_at
            `,
          ],
          { concurrency: 2 },
        );
        const group = <Row extends { readonly run_id: string }>(rows: ReadonlyArray<Row>) => {
          const byRun = new Map<string, Array<Row>>();
          for (const row of rows) byRun.set(row.run_id, [...(byRun.get(row.run_id) ?? []), row]);
          return byRun;
        };
        return render(runs, group(steps), group(waits));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not read the workflow runs of a thread", {
            threadId,
            cause,
          }).pipe(Effect.as("")),
        ),
      );
    });
    return ThreadWorkflowContext.of({ buildForThread });
  }),
);
