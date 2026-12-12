import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { WorkflowIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import type { WorkflowLaunchDraft } from "~/composerDraftStore";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import { readWorkflowLaunchForm, type WorkflowLaunchField } from "./workflowLaunchPayload";

/** The workflow chip in the composer's controls: picks the workflow to start, or closes the mode. */
export function ComposerWorkflowControl({
  environmentId,
  workflowLaunch,
  disabledReason,
  size = "sm",
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly workflowLaunch: WorkflowLaunchDraft | null;
  /** Why starting a workflow cannot be picked now; the chip then explains instead of opening. */
  readonly disabledReason: string | null;
  readonly size?: ComposerControlSize;
  readonly onChange: (workflowLaunch: WorkflowLaunchDraft | null) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useComposerMenuState(disabledReason !== null);
  const enabled = useWorkflowEnvironmentIds().includes(environmentId);
  const canStart = useAtomValue(serverEnvironment.startWorkflowRun.permissionAtom(environmentId));
  const live = useEnvironmentQuery(
    canStart ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );
  if (!enabled) return null;
  const workflows = live.data?.workflows ?? [];
  const picked = workflowLaunch?.workflow ?? null;
  const tooltip = disabledReason ?? gt`Start a workflow from this thread`;
  const unavailable = !canStart || disabledReason !== null;
  const chip = (
    <ComposerControl
      size={size}
      aria-pressed={picked !== null}
      aria-label={picked === null ? gt`Start a workflow` : gt`Workflow: ${{ workflow: picked }}`}
      data-composer-workflow-control="true"
      className={picked === null ? undefined : "text-foreground"}
      disabled={unavailable}
    />
  );
  const chipBody = (
    <>
      <ComposerControlIcon icon={WorkflowIcon} size={size} />
      <span data-composer-control-label>{picked ?? gt`Workflow`}</span>
    </>
  );
  if (unavailable) {
    return (
      <Tooltip>
        <TooltipTrigger render={chip}>{chipBody}</TooltipTrigger>
        <TooltipPopup side="top">
          {canStart ? tooltip : gt`This connection cannot start workflows.`}
        </TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger render={<MenuTrigger render={chip} />}>{chipBody}</TooltipTrigger>
        <TooltipPopup side="top">{tooltip}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        {picked === null ? null : (
          <MenuItem onClick={() => onChange(null)}>
            <XIcon />
            <MenuItemLabel>
              <T>Send as a normal message</T>
            </MenuItemLabel>
          </MenuItem>
        )}
        {workflows.length === 0 ? (
          <p className="max-w-64 px-2 py-1.5 text-muted-foreground text-xs">
            <T>This machine has no workflows registered yet.</T>
          </p>
        ) : (
          workflows.map((workflow) => (
            <MenuItem
              key={workflow.name}
              closeOnClick
              onClick={() =>
                onChange(picked === workflow.name ? workflowLaunch : { workflow: workflow.name })
              }
            >
              <MenuItemLabel>{workflow.name}</MenuItemLabel>
              <span className="ms-auto truncate text-muted-foreground text-xs">
                {workflow.triggers.length === 0 ? gt`By hand` : workflow.triggers.join(", ")}
              </span>
            </MenuItem>
          ))
        )}
      </MenuPopup>
    </Menu>
  );
}

/**
 * The mode's own strip above the composer: what the workflow is, what the composer text goes
 * to, and the fields it asks for. A payload the server does not describe takes JSON instead.
 */
export function ComposerWorkflowLaunchBar({
  environmentId,
  workflowLaunch,
  workspaceCwd,
  onChange,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly workflowLaunch: WorkflowLaunchDraft;
  readonly workspaceCwd: string | null;
  readonly onChange: (workflowLaunch: WorkflowLaunchDraft) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const summary = live.data?.workflows.find(
    (workflow) => workflow.name === workflowLaunch.workflow,
  );
  const form = readWorkflowLaunchForm(summary?.payloadSchema);
  const fieldsId = useId();
  const [jsonFor, setJsonFor] = useState(workflowLaunch.workflow);
  const [showJson, setShowJson] = useState(workflowLaunch.json !== undefined);
  // A different workflow must not keep the previous one's JSON editor, or a hidden override.
  if (jsonFor !== workflowLaunch.workflow) {
    setJsonFor(workflowLaunch.workflow);
    setShowJson(workflowLaunch.json !== undefined);
  }
  const typed = workflowLaunch.fields ?? {};
  const setField = (name: string, value: string) => {
    const next = { ...typed };
    if (value.length === 0) delete next[name];
    else next[name] = value;
    onChange({
      workflow: workflowLaunch.workflow,
      ...(Object.keys(next).length > 0 ? { fields: next } : {}),
      ...(workflowLaunch.json === undefined ? {} : { json: workflowLaunch.json }),
    });
  };
  const primary = form.kind === "form" ? form.fields.find((field) => field.primary) : undefined;
  return (
    <div
      data-composer-workflow-launch="true"
      className="flex min-w-0 flex-col gap-1.5 border-b border-border/60 px-2 py-1.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <WorkflowIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-medium">
          <T>
            Start <Var>{workflowLaunch.workflow}</Var>
          </T>
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {primary ? (
            <T>
              The message goes to <Var>{primary.name}</Var>
            </T>
          ) : form.kind === "raw" ? (
            <T>Write the payload as JSON</T>
          ) : (
            <T>No fields to fill in</T>
          )}
        </span>
        {form.kind === "form" ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              if (!showJson) {
                setShowJson(true);
                return;
              }
              // A hidden override would still replace the form and the composer text.
              const { workflow, fields } = workflowLaunch;
              onChange(fields === undefined ? { workflow } : { workflow, fields });
              setShowJson(false);
            }}
          >
            {showJson ? gt`Hide JSON` : gt`Edit as JSON`}
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Send as a normal message`}
          onClick={onClose}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
      {showJson || form.kind === "raw" ? (
        <Textarea
          size="sm"
          rows={3}
          aria-label={gt`Workflow payload as JSON`}
          placeholder={gt`{"task": "…"}`}
          value={workflowLaunch.json ?? ""}
          onChange={(event) =>
            onChange({
              workflow: workflowLaunch.workflow,
              ...(workflowLaunch.fields ? { fields: workflowLaunch.fields } : {}),
              json: event.target.value,
            })
          }
        />
      ) : null}
      {form.kind === "form" && !showJson ? (
        <div className="grid min-w-0 gap-1.5 sm:grid-cols-2">
          {form.fields
            .filter((field) => !field.primary && field.context !== "thread")
            .map((field) => (
              <WorkflowFieldInput
                key={field.name}
                id={`${fieldsId}-${field.name}`}
                field={field}
                value={typed[field.name] ?? ""}
                contextValue={field.context === "project" ? workspaceCwd : null}
                onChange={(value) => setField(field.name, value)}
              />
            ))}
        </div>
      ) : null}
    </div>
  );
}

function WorkflowFieldInput({
  id,
  field,
  value,
  contextValue,
  onChange,
}: {
  readonly id: string;
  readonly field: WorkflowLaunchField;
  readonly value: string;
  /** What the composer fills in for this field by itself, shown read-only. */
  readonly contextValue: string | null;
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const label = (
    <label htmlFor={id} className="min-w-0 truncate text-muted-foreground">
      {field.name}
      {field.required ? " *" : null}
    </label>
  );
  if (contextValue !== null) {
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        {label}
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                id={id}
                className="min-w-0 truncate rounded-md bg-input/40 px-2 py-1 font-mono text-foreground"
              />
            }
          >
            {contextValue}
          </TooltipTrigger>
          <TooltipPopup side="top">{contextValue}</TooltipPopup>
        </Tooltip>
      </div>
    );
  }
  if (field.kind === "boolean" || field.kind === "enum") {
    return (
      <div className="flex min-w-0 flex-col gap-0.5">
        {label}
        <select
          id={id}
          className="h-7 min-w-0 rounded-md border border-input bg-background px-2 text-foreground outline-none focus-visible:border-ring"
          value={value}
          aria-label={gt`${{ field: field.name }}`}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{field.required ? gt`Choose one` : gt`Not set`}</option>
          {(field.kind === "boolean" ? ["true", "false"] : field.options).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      {label}
      <Input
        id={id}
        size="sm"
        inputMode={field.kind === "string" ? undefined : "decimal"}
        value={value}
        placeholder={field.description ?? undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
