import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  readWorkflowQuestion,
  type WorkflowQuestionChoice,
  type WorkflowQuestionView,
} from "@t3tools/client-runtime/workflows";
import type { EnvironmentId, WorkflowQuestion } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import {
  readWorkflowAnswerFields,
  workflowAskFormFields,
  type WorkflowObjectField,
} from "../chat/workflowLaunchPayload";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { m } from "~/i18n/messages";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

export interface WorkflowAskThreadTarget {
  readonly threadId: string;
  readonly environmentId: string | null;
}

interface AnswerDraft {
  readonly reason: string | null;
  readonly fields: Readonly<Record<string, string>>;
}

const EMPTY_DRAFT: AnswerDraft = { reason: null, fields: {} };
const answerDrafts = new Map<string, AnswerDraft>();
const draftListeners = new Set<() => void>();
let draftVersion = 0;

function draftKey(question: WorkflowQuestion): string {
  return `${question.runId}:${question.name}:${question.askedAt}`;
}

function subscribeDrafts(listener: () => void): () => void {
  draftListeners.add(listener);
  return () => draftListeners.delete(listener);
}

function publishDraft(key: string, draft: AnswerDraft | null): void {
  if (draft === null) answerDrafts.delete(key);
  else answerDrafts.set(key, draft);
  draftVersion += 1;
  for (const listener of draftListeners) listener();
}

function useAnswerDraft(key: string): AnswerDraft {
  const version = useSyncExternalStore(
    subscribeDrafts,
    () => draftVersion,
    () => draftVersion,
  );
  void version;
  return answerDrafts.get(key) ?? EMPTY_DRAFT;
}

function commandError(result: AtomCommandResult<unknown, unknown>): string | null {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  const squashed = squashAtomCommandFailure(result);
  return squashed instanceof Error ? squashed.message : String(squashed);
}

/**
 * The choices, reason and extra fields of one workflow question. The feed and the thread
 * timeline each draw their own shell around it. A draft survives the card being replaced.
 */
export function WorkflowAskForm({
  environmentId,
  question,
  onOpenThread,
}: {
  readonly environmentId: EnvironmentId;
  readonly question: WorkflowQuestion;
  readonly onOpenThread?: (thread: WorkflowAskThreadTarget) => void;
}) {
  const gt = useGT();
  const view = readWorkflowQuestion(question);
  const key = draftKey(question);
  const draft = useAnswerDraft(key);
  const reason = draft.reason;
  const setReason = (next: string | null) =>
    publishDraft(key, { reason: next, fields: draft.fields });
  const setField = (name: string, value: string) =>
    publishDraft(key, { reason: draft.reason, fields: { ...draft.fields, [name]: value } });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reasonFor, setReasonFor] = useState<string | null>(null);
  const reasonRef = useRef<HTMLInputElement>(null);
  const canAnswer = useAtomValue(
    serverEnvironment.answerWorkflowQuestion.permissionAtom(environmentId),
  );
  const answer = useAtomCommand(serverEnvironment.answerWorkflowQuestion, {
    label: "workflow answer",
    reportFailure: false,
  });
  const schemaFields = workflowAskFormFields(view.inputSchema);
  const thread = question.thread;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the reason once a choice refuses to send without one
  useEffect(() => {
    if (reasonFor !== null) reasonRef.current?.focus();
  }, [reasonFor]);

  const choose = async (choice: WorkflowQuestionChoice) => {
    if (busy || !canAnswer) return;
    const given = reason?.trim() ?? "";
    if (choice.requireReason && given === "") {
      setReasonFor(choice.value);
      if (reason === null) setReason("");
      return;
    }
    const parsed = readWorkflowAnswerFields(view.inputSchema, draft.fields, m);
    if (!parsed.ok) {
      setError(parsed.reason);
      return;
    }
    setBusy(true);
    setError(null);
    const input = {
      runId: question.runId,
      name: question.name,
      choice: choice.value,
      ...(given === "" ? {} : { reason: given }),
      ...(parsed.fields === undefined ? {} : { fields: parsed.fields }),
    };
    const result = await answer({ environmentId, input });
    setBusy(false);
    const failed = commandError(result);
    if (failed !== null) {
      setError(failed);
      return;
    }
    publishDraft(key, null);
  };

  return (
    <div className="min-w-0">
      <QuestionFacts view={view} />
      <WorkflowAskSchemaFields
        schemaFields={schemaFields}
        values={draft.fields}
        disabled={busy || !canAnswer}
        onChange={(name, value) => {
          setError(null);
          setField(name, value);
        }}
      />
      <div className="mt-2.5 flex flex-wrap items-start gap-2">
        {view.choices.map((choice, index) => (
          <div key={choice.value} className="flex flex-col items-start gap-1">
            <Button
              size="sm"
              variant={index === 0 ? "default" : "outline"}
              disabled={busy || !canAnswer}
              onClick={() => void choose(choice)}
            >
              {choice.value}
            </Button>
            {choice.description === null ? null : (
              <span className="max-w-60 text-xs text-muted-foreground">{choice.description}</span>
            )}
          </div>
        ))}
      </div>
      {reason === null || (thread !== null && onOpenThread !== undefined) ? (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {reason !== null ? null : (
            <button
              type="button"
              disabled={busy || !canAnswer}
              className="cursor-pointer hover:text-foreground disabled:cursor-default"
              onClick={() => setReason("")}
            >
              <T>Add a reason</T>
            </button>
          )}
          {thread === null || onOpenThread === undefined ? null : (
            <button
              type="button"
              className="cursor-pointer hover:text-foreground"
              onClick={() => onOpenThread(thread)}
            >
              <T>Ask the agent first</T>
            </button>
          )}
        </div>
      ) : null}
      {reason === null ? null : (
        <div className="mt-2">
          <Input
            ref={reasonRef}
            size="sm"
            value={reason}
            disabled={busy || !canAnswer}
            aria-invalid={reasonFor !== null && reason.trim() === ""}
            aria-label={gt`Reason for ${{ title: view.title }}`}
            placeholder={gt`Why, in a sentence. It goes with whichever answer you pick.`}
            onChange={(event) => {
              setError(null);
              setReason(event.currentTarget.value);
            }}
          />
          {reasonFor === null || reason.trim() !== "" ? null : (
            <p className="mt-1 text-xs text-muted-foreground">
              <T>
                <Var>{reasonFor}</Var> needs a reason.
              </T>
            </p>
          )}
        </div>
      )}
      {error === null ? null : (
        <p className="mt-2 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {!canAnswer ? (
        <p className="mt-2 text-xs text-muted-foreground">
          <T>You can't answer this from here.</T>
        </p>
      ) : null}
    </div>
  );
}

function QuestionFacts({ view }: { readonly view: WorkflowQuestionView }) {
  return (
    <>
      <h3 className="text-sm font-semibold break-words">{view.title}</h3>
      {view.body === null ? null : (
        <ChatMarkdown text={view.body} cwd={undefined} className="mt-1 text-sm" />
      )}
      {view.dataFields.length === 0 ? null : (
        <dl className="mt-2 space-y-1 text-sm">
          {view.dataFields.map((field) => (
            <div key={`${field.label}:${field.value}`} className="flex min-w-0 gap-2">
              <dt className="shrink-0 text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0 break-words whitespace-pre-wrap">{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {view.links.length === 0 ? null : (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {view.links.map((link) => (
            <Button
              key={`${link.label}:${link.url}`}
              size="sm"
              variant="outline"
              render={<a href={link.url} target="_blank" rel="noreferrer" />}
            >
              {link.label}
              <ExternalLinkIcon aria-hidden />
            </Button>
          ))}
        </div>
      )}
    </>
  );
}

export function WorkflowAskSchemaFields({
  schemaFields,
  values,
  disabled,
  onChange,
}: {
  readonly schemaFields: ReadonlyArray<WorkflowObjectField>;
  readonly values: Readonly<Record<string, string>>;
  readonly disabled: boolean;
  readonly onChange: (name: string, value: string) => void;
}) {
  if (schemaFields.length === 0) return null;
  return (
    <div className="mt-2.5 flex flex-col gap-2">
      {schemaFields.map((field) => (
        <SchemaField
          key={field.name}
          field={field}
          value={values[field.name] ?? ""}
          disabled={disabled}
          onChange={(value) => onChange(field.name, value)}
        />
      ))}
    </div>
  );
}

function SchemaField({
  field,
  value,
  disabled,
  onChange,
}: {
  readonly field: WorkflowObjectField;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const baseId = useId();
  const id = `${baseId}-${field.name}`;
  const label = (
    <label htmlFor={id} className="min-w-0 truncate text-xs text-muted-foreground">
      {field.name}
      {field.required ? " *" : null}
    </label>
  );
  if (field.kind === "boolean" || field.kind === "enum") {
    const options = field.kind === "boolean" ? ["true", "false"] : field.options;
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        {label}
        <select
          id={id}
          disabled={disabled}
          className="h-7 min-w-0 rounded-md border border-input bg-background px-2 text-foreground outline-none focus-visible:border-ring disabled:opacity-64"
          value={value}
          aria-label={gt`${{ field: field.name }}`}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{field.required ? gt`Choose one` : gt`Not set`}</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        {field.description === null ? null : (
          <span className="text-xs text-muted-foreground">{field.description}</span>
        )}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {label}
      <Input
        id={id}
        size="sm"
        disabled={disabled}
        inputMode={field.kind === "string" ? undefined : "decimal"}
        value={value}
        placeholder={field.description ?? undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
