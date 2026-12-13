import {
  allWorkflowRunNodes,
  groupWorkflowRuns,
  withWorkflowRun,
  workflowReferenceIssue,
  workflowReferencePullRequest,
  workflowReferenceThreadId,
} from "@t3tools/client-runtime/workflows";
import {
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
  type WorkflowRunReference,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { msg, T } from "gt-react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { m } from "../../i18n/messages";
import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  isWorkflowRunAcknowledged,
  isWorkflowRunAcknowledgeable,
  useWorkflowAckStore,
} from "../../workflowAckStore";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { WorkflowRunFeed, type WorkflowThreadTarget } from "./WorkflowRunFeed";
import { buildWorkflowInterventionPrompt } from "./workflowUpcomingSteps";

/**
 * One run, in the thread's panel, using the same feed as the Workflows page.
 * The thread's other tabs stay; this one only replaces itself.
 */
export function ThreadWorkflowRunPanel({
  threadRef,
  environmentId,
  runId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const detail = useEnvironmentQuery(
    serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  const { environments } = useEnvironments();
  const acknowledgedByRunKey = useWorkflowAckStore((state) => state.acknowledgedByRunKey);
  const snapshot = live.data;
  const assembled = withWorkflowRun(
    snapshot ?? { workflows: [], runs: [], questions: [] },
    detail.data,
  );
  const node = allWorkflowRunNodes(
    groupWorkflowRuns(assembled.workflows, assembled.runs, assembled.questions),
  ).find((candidate) => candidate.run.runId === runId);
  // Either feed can carry the run: the live list, or the run read on its own once it has left that list.
  const waiting = node === undefined && (live.isPending || detail.isPending);

  if (waiting) {
    return (
      <p className="p-4 text-xs text-muted-foreground" role="status">
        <T>Loading the run…</T>
      </p>
    );
  }
  if (node === undefined) {
    return (
      <p className="p-4 text-xs text-muted-foreground" role="status">
        {detail.error ?? <T>This run is not on this server anymore.</T>}
      </p>
    );
  }

  const activeRun = detail.data?.run ?? node.run;
  const canAcknowledge =
    isWorkflowRunAcknowledgeable(activeRun) &&
    !isWorkflowRunAcknowledged(activeRun, environmentId, acknowledgedByRunKey);
  const acknowledgeRun = () => {
    useWorkflowAckStore.getState().acknowledge(environmentId, activeRun.runId, activeRun.updatedAt);
  };
  const handToAgent = () => {
    const prompt = buildWorkflowInterventionPrompt({
      run: activeRun,
      steps: detail.data?.steps ?? [],
    });
    const existing = useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "";
    const nextPrompt = existing.trim() === "" ? prompt : `${existing.trimEnd()}\n\n${prompt}`;
    useComposerDraftStore.getState().setPrompt(threadRef, nextPrompt);
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg("Added workflow context to composer draft")),
      }),
    );
  };
  const titleOf = (id: string) =>
    assembled.runs.find((candidate) => candidate.runId === id)?.title ??
    detail.data?.children?.find((candidate) => candidate.runId === id)?.title ??
    id;
  const environmentLabel = (id: string) =>
    environments.find((environment) => environment.environmentId === id)?.label ?? id;
  const openRun = (nextRunId: string) => {
    useRightPanelStore
      .getState()
      .openWorkflowRun(
        threadRef,
        { environmentId, runId: nextRunId, title: titleOf(nextRunId) },
        { placement: "alongside" },
      );
  };
  const openThread = (thread: WorkflowThreadTarget) => {
    const store = useRightPanelStore.getState();
    if (thread.environmentId === null || thread.environmentId === environmentId) {
      store.openThread(threadRef, ThreadId.make(thread.threadId));
      return;
    }
    const linkedEnvironmentId = EnvironmentId.make(thread.environmentId);
    store.openLinkedThread(threadRef, {
      viaEnvironmentId: environmentId,
      environmentId: linkedEnvironmentId,
      threadId: ThreadId.make(thread.threadId),
      label: environmentLabel(linkedEnvironmentId),
      title: null,
    });
  };
  const openReference = (reference: WorkflowRunReference) => {
    const store = useRightPanelStore.getState();
    const threadId = workflowReferenceThreadId(reference);
    if (threadId !== null) {
      openThread({ threadId, environmentId: null });
      return;
    }
    const pullRequest = workflowReferencePullRequest(reference);
    if (pullRequest !== null) {
      store.openPullRequest(threadRef, {
        environmentId,
        projectId: pullRequest.projectId,
        repository: pullRequest.repository,
        number: pullRequest.number,
        ...(pullRequest.host === undefined ? {} : { host: pullRequest.host }),
        ...(reference.url === null ? {} : { url: reference.url }),
      });
      return;
    }
    const issue = workflowReferenceIssue(reference);
    if (issue === null) return;
    store.openIssue(threadRef, {
      environmentId,
      projectId: issue.projectId,
      tracker: issue.tracker,
      ...(issue.host === undefined ? {} : { host: issue.host }),
      scope: issue.scope,
      key: issue.key,
      ...(reference.url === null ? {} : { url: reference.url }),
    });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <WorkflowRunFeed
        environmentId={environmentId}
        node={node}
        parent={null}
        shownTab={null}
        embedded
        onSelect={(nextRunId) => {
          if (nextRunId !== null && nextRunId !== runId) openRun(nextRunId);
        }}
        onOpenThread={openThread}
        onOpenReference={(reference) => openReference(reference)}
        {...(canAcknowledge ? { onAcknowledge: acknowledgeRun, onHandToAgent: handToAgent } : {})}
        context={
          <div className="flex justify-end text-xs text-muted-foreground">
            <Link
              to="/workflows"
              search={{ env: environmentId, run: runId }}
              className="underline underline-offset-2 hover:text-foreground"
            >
              <T>Open in Workflows</T>
            </Link>
          </div>
        }
      />
    </div>
  );
}
