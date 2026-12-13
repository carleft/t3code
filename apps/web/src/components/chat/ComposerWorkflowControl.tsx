import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { WorkflowIcon, XIcon } from "lucide-react";

import type { WorkflowLaunchDraft } from "~/composerDraftStore";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";

/** The workflow switch in the composer's controls, in the same place as Plan mode. */
export function ComposerWorkflowControl({
  environmentId,
  workflowLaunch,
  disabledReason,
  size = "sm",
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly workflowLaunch: WorkflowLaunchDraft | null;
  /** Why the switch cannot be changed now; the chip then explains instead of opening. */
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
  const label = picked === null ? gt`Workflow` : gt`Workflow: ${{ workflow: picked }}`;
  const tooltip =
    disabledReason ?? (picked === null ? gt`Start a workflow from this thread` : label);
  const unavailable = !canStart || disabledReason !== null;
  const chip = (
    <ComposerControl
      size={size}
      aria-pressed={picked !== null}
      aria-label={label}
      data-composer-workflow-control="true"
      disabled={unavailable}
    />
  );
  const chipBody = (
    <>
      <ComposerControlIcon icon={WorkflowIcon} size={size} />
      <span data-composer-control-label>{label}</span>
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
