import type {
  OrchestrationV2ProviderTurn,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  TurnThroughput,
} from "@t3tools/contracts";
import { mergeTurnThroughputs } from "@t3tools/shared/tokenThroughput";
import * as DateTime from "effect/DateTime";

export interface ThreadThroughputSummary {
  readonly latest: TurnThroughput | null;
  readonly session: TurnThroughput | null;
  readonly timedTurnCount: number;
}

export function deriveAssistantTurnThroughput(input: {
  readonly providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly attempts: ReadonlyArray<{ readonly id: string; readonly runId: RunId }>;
  readonly providerTurnId: ProviderTurnId | null;
  readonly runId: RunId | null;
}): TurnThroughput | null {
  if (input.runId !== null) {
    const attemptIds = new Set(
      input.attempts
        .filter((attempt) => attempt.runId === input.runId)
        .map((attempt) => attempt.id),
    );
    const matchingTurns = input.providerTurns.filter(
      (turn) =>
        turn.throughput !== undefined &&
        ((turn.runAttemptId !== null && attemptIds.has(turn.runAttemptId)) ||
          (input.providerTurnId !== null && turn.id === input.providerTurnId)),
    );
    if (matchingTurns.length > 0) {
      return mergeTurnThroughputs(matchingTurns.map((turn) => turn.throughput)) ?? null;
    }
  }
  if (input.providerTurnId !== null) {
    const turn = input.providerTurns.find((entry) => entry.id === input.providerTurnId);
    if (turn?.throughput !== undefined) return turn.throughput;
  }
  return null;
}

export function deriveThreadThroughputSummary(
  providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn>,
  activeProviderThreadId?: ProviderThreadId | null,
): ThreadThroughputSummary {
  const scoped =
    activeProviderThreadId == null
      ? providerTurns
      : providerTurns.filter((turn) => turn.providerThreadId === activeProviderThreadId);
  const candidates = scoped.some((turn) => turn.throughput !== undefined) ? scoped : providerTurns;
  const timedTurns = candidates.filter((turn) => turn.throughput !== undefined);
  if (timedTurns.length === 0) {
    return { latest: null, session: null, timedTurnCount: 0 };
  }

  const turnTimestampMs = (turn: OrchestrationV2ProviderTurn) => {
    const at = turn.completedAt ?? turn.startedAt;
    return at === null ? 0 : DateTime.toEpochMillis(at);
  };
  let latestTurn = timedTurns[0]!;
  for (let index = 1; index < timedTurns.length; index += 1) {
    const turn = timedTurns[index]!;
    const currentMs = turnTimestampMs(turn);
    const bestMs = turnTimestampMs(latestTurn);
    if (currentMs > bestMs || (currentMs === bestMs && turn.ordinal >= latestTurn.ordinal)) {
      latestTurn = turn;
    }
  }

  return {
    latest: latestTurn.throughput ?? null,
    session: mergeTurnThroughputs(timedTurns.map((turn) => turn.throughput)) ?? null,
    timedTurnCount: timedTurns.length,
  };
}
