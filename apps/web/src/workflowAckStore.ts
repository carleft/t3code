import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

/** Separates environment and run so the same run id on two servers cannot confirm the other. */
export const workflowAckKey = (environmentId: string, runId: string) =>
  `${environmentId}\u0000${runId}`;

interface WorkflowAckState {
  readonly acknowledgedByRunKey: Readonly<Record<string, string>>;
  readonly acknowledge: (environmentId: string, runId: string, updatedAt: string) => void;
  readonly unacknowledge: (environmentId: string, runId: string) => void;
  readonly clear: () => void;
}

export const useWorkflowAckStore = create<WorkflowAckState>()(
  persist(
    (set) => ({
      acknowledgedByRunKey: {},
      acknowledge: (environmentId, runId, updatedAt) =>
        set((state) => {
          const key = workflowAckKey(environmentId, runId);
          if (state.acknowledgedByRunKey[key] === updatedAt) return state;
          return {
            acknowledgedByRunKey: { ...state.acknowledgedByRunKey, [key]: updatedAt },
          };
        }),
      unacknowledge: (environmentId, runId) =>
        set((state) => {
          const key = workflowAckKey(environmentId, runId);
          if (state.acknowledgedByRunKey[key] === undefined) return state;
          const acknowledgedByRunKey = { ...state.acknowledgedByRunKey };
          delete acknowledgedByRunKey[key];
          return { acknowledgedByRunKey };
        }),
      clear: () => set({ acknowledgedByRunKey: {} }),
    }),
    {
      name: "t3code:workflow-ack:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ acknowledgedByRunKey: state.acknowledgedByRunKey }),
    },
  ),
);

/**
 * A run still going is never confirmed. Cancelled and skipped need no confirmation. Anything
 * else counts only when the stored stamp is still this revision of the run.
 */
export function isWorkflowRunAcknowledged(
  run: Pick<WorkflowRun, "runId" | "status" | "endedAt" | "updatedAt">,
  environmentId: string,
  acknowledgedByRunKey: Readonly<Record<string, string>>,
): boolean {
  if (run.status === "cancelled" || run.status === "skipped") return true;
  if (run.endedAt === null && run.status !== "paused") return false;
  return acknowledgedByRunKey[workflowAckKey(environmentId, run.runId)] === run.updatedAt;
}

export function isWorkflowRunAcknowledgeable(run: Pick<WorkflowRun, "status">): boolean {
  return run.status === "completed" || run.status === "paused" || run.status === "stopped";
}

const attentionRank = (run: Pick<WorkflowRun, "endedAt" | "status">) => {
  if (run.endedAt === null && run.status !== "paused") return 1;
  if (run.status === "paused") return 2;
  return 3;
};

/** Needs you, then work in progress, then an ending the person has not confirmed yet. */
export function partitionThreadWorkflowRuns(input: {
  readonly environmentId: string;
  readonly runs: ReadonlyArray<WorkflowRun>;
  readonly questions: ReadonlyArray<WorkflowQuestion>;
  readonly acknowledgedByRunKey: Readonly<Record<string, string>>;
}): {
  readonly attention: ReadonlyArray<WorkflowRun>;
  readonly history: ReadonlyArray<WorkflowRun>;
} {
  const questionRunIds = new Set(input.questions.map((question) => question.runId));
  const attention: Array<{ readonly run: WorkflowRun; readonly rank: number }> = [];
  const history: WorkflowRun[] = [];
  for (const run of input.runs) {
    if (questionRunIds.has(run.runId)) {
      attention.push({ run, rank: 0 });
      continue;
    }
    if (!isWorkflowRunAcknowledged(run, input.environmentId, input.acknowledgedByRunKey)) {
      attention.push({ run, rank: attentionRank(run) });
      continue;
    }
    history.push(run);
  }
  attention.sort(
    (left, right) =>
      left.rank - right.rank ||
      right.run.updatedAt.localeCompare(left.run.updatedAt) ||
      right.run.runId.localeCompare(left.run.runId),
  );
  history.sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || right.runId.localeCompare(left.runId),
  );
  return {
    attention: attention.map((entry) => entry.run),
    history,
  };
}
