import {
  isOrchestrationV2WorkActive,
  isToolLifecycleItemType,
  type NodeId,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderTurnTokenUsage,
  type ProviderThreadId,
  type ProviderTurnId,
  type ThreadTokenUsageSnapshot,
  type TurnThroughput,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { buildTurnThroughput } from "@t3tools/shared/tokenThroughput";
import * as DateTime from "effect/DateTime";

interface TurnTimingState {
  readonly providerThreadId: ProviderThreadId;
  segmentStartMs: number | null;
  segmentFirstOutputMs: number | null;
  segmentLastOutputMs: number | null;
  accumulatedPrefillMs: number;
  accumulatedDecodeMs: number;
  readonly activeToolIds: Set<string>;
  readonly textLengthByItemId: Map<string, number>;
  readonly baselineThreadUsage: ThreadTokenUsageSnapshot | null;
  latestTokenUsage: OrchestrationV2ProviderTurnTokenUsage | undefined;
}

const TERMINAL_TURN_STATUSES = new Set(["completed", "interrupted", "failed", "cancelled"]);

function dateTimeMillis(value: DateTime.DateTime | null | undefined, fallbackMs: number): number {
  return DateTime.isDateTime(value) ? DateTime.toEpochMillis(value) : fallbackMs;
}

function isTerminalTurnStatus(status: OrchestrationV2ProviderTurn["status"]): boolean {
  return TERMINAL_TURN_STATUSES.has(status);
}

function flushOpenSegment(state: TurnTimingState): void {
  if (state.segmentFirstOutputMs === null) return;
  if (state.segmentStartMs !== null && state.segmentFirstOutputMs > state.segmentStartMs) {
    state.accumulatedPrefillMs += state.segmentFirstOutputMs - state.segmentStartMs;
  }
  if (
    state.segmentLastOutputMs !== null &&
    state.segmentLastOutputMs > state.segmentFirstOutputMs
  ) {
    state.accumulatedDecodeMs += state.segmentLastOutputMs - state.segmentFirstOutputMs;
  }
  state.segmentStartMs = null;
  state.segmentFirstOutputMs = null;
  state.segmentLastOutputMs = null;
}

function recordOutputObservation(
  state: TurnTimingState,
  itemKey: string,
  textLength: number,
  nowMs: number,
): void {
  if (textLength <= 0) return;
  const previousLength = state.textLengthByItemId.get(itemKey) ?? 0;
  if (textLength <= previousLength) return;
  state.textLengthByItemId.set(itemKey, textLength);

  if (state.segmentFirstOutputMs === null) {
    state.segmentFirstOutputMs = nowMs;
  }
  state.segmentLastOutputMs = nowMs;
}

function extractObservedTokenCounts(
  turn: OrchestrationV2ProviderTurn,
  state: TurnTimingState,
  latestThreadUsage: ThreadTokenUsageSnapshot | null,
): { readonly prefillTokens: number | undefined; readonly decodeTokens: number | undefined } {
  const turnUsage = turn.turnTokenUsage;
  if (turnUsage?.localCommand === true) {
    return { prefillTokens: undefined, decodeTokens: undefined };
  }
  if (turnUsage !== undefined && turnUsage.usageStatus !== "unavailable") {
    return {
      prefillTokens: turnUsage.inputTokens,
      decodeTokens: turnUsage.outputTokens,
    };
  }

  const liveUsage = turn.tokenUsage ?? state.latestTokenUsage;
  if (liveUsage !== undefined) {
    const prefillTokens = liveUsage.inputTokens ?? liveUsage.usedTokens;
    const decodeTokens = liveUsage.outputTokens;
    if (
      (prefillTokens !== undefined && prefillTokens > 0) ||
      (decodeTokens !== undefined && decodeTokens > 0)
    ) {
      return { prefillTokens, decodeTokens };
    }
  }

  if (latestThreadUsage !== null) {
    const baseline = state.baselineThreadUsage;
    const prefillTokens =
      latestThreadUsage.lastInputTokens ??
      (latestThreadUsage.inputTokens !== undefined
        ? baseline?.inputTokens !== undefined &&
          latestThreadUsage.inputTokens >= baseline.inputTokens
          ? latestThreadUsage.inputTokens - baseline.inputTokens
          : latestThreadUsage.inputTokens
        : latestThreadUsage.lastUsedTokens);
    const decodeTokens =
      latestThreadUsage.lastOutputTokens ??
      (latestThreadUsage.outputTokens !== undefined
        ? baseline?.outputTokens !== undefined &&
          latestThreadUsage.outputTokens >= baseline.outputTokens
          ? latestThreadUsage.outputTokens - baseline.outputTokens
          : latestThreadUsage.outputTokens
        : undefined);
    return { prefillTokens, decodeTokens };
  }

  return { prefillTokens: undefined, decodeTokens: undefined };
}

function mergeNativeAndObservedThroughput(
  nativeThroughput: TurnThroughput | undefined,
  observedThroughput: TurnThroughput | undefined,
): TurnThroughput | undefined {
  if (nativeThroughput === undefined) return observedThroughput;
  if (observedThroughput === undefined) return nativeThroughput;

  const hasNativePrefill =
    nativeThroughput.prefillTokens !== undefined &&
    nativeThroughput.prefillTokens > 0 &&
    nativeThroughput.prefillDurationMs !== undefined &&
    nativeThroughput.prefillDurationMs > 0;
  const hasNativeDecode =
    nativeThroughput.decodeTokens !== undefined &&
    nativeThroughput.decodeTokens > 0 &&
    nativeThroughput.decodeDurationMs !== undefined &&
    nativeThroughput.decodeDurationMs > 0;

  if (hasNativePrefill && hasNativeDecode) return nativeThroughput;

  return buildTurnThroughput({
    prefillTokens: hasNativePrefill
      ? nativeThroughput.prefillTokens
      : observedThroughput.prefillTokens,
    prefillDurationMs: hasNativePrefill
      ? nativeThroughput.prefillDurationMs
      : observedThroughput.prefillDurationMs,
    decodeTokens: hasNativeDecode ? nativeThroughput.decodeTokens : observedThroughput.decodeTokens,
    decodeDurationMs: hasNativeDecode
      ? nativeThroughput.decodeDurationMs
      : observedThroughput.decodeDurationMs,
    timingSource: nativeThroughput.timingSource ?? observedThroughput.timingSource,
  });
}

export interface TurnThroughputTracker {
  readonly observe: (
    event: ProviderAdapter.ProviderAdapterV2Event,
    nowMs: number,
  ) => ProviderAdapter.ProviderAdapterV2Event;
}

export function makeTurnThroughputTracker(initial?: {
  readonly providerThreadId?: ProviderThreadId;
  readonly contextUsage?: ThreadTokenUsageSnapshot | null;
}): TurnThroughputTracker {
  const turns = new Map<ProviderTurnId, TurnTimingState>();
  const activeTurnByThread = new Map<ProviderThreadId, ProviderTurnId>();
  const activeTurnByNode = new Map<NodeId, ProviderTurnId>();
  const latestThreadUsageById = new Map<ProviderThreadId, ThreadTokenUsageSnapshot | null>();
  if (initial?.providerThreadId !== undefined) {
    latestThreadUsageById.set(initial.providerThreadId, initial.contextUsage ?? null);
  }

  const ensureTurnState = (
    turnId: ProviderTurnId,
    providerThreadId: ProviderThreadId,
    startedAtMs: number,
  ): TurnTimingState => {
    const existing = turns.get(turnId);
    if (existing !== undefined) return existing;
    const created: TurnTimingState = {
      providerThreadId,
      segmentStartMs: startedAtMs,
      segmentFirstOutputMs: null,
      segmentLastOutputMs: null,
      accumulatedPrefillMs: 0,
      accumulatedDecodeMs: 0,
      activeToolIds: new Set(),
      textLengthByItemId: new Map(),
      baselineThreadUsage: latestThreadUsageById.get(providerThreadId) ?? null,
      latestTokenUsage: undefined,
    };
    turns.set(turnId, created);
    return created;
  };

  return {
    observe(event, nowMs) {
      switch (event.type) {
        case "provider_thread.updated": {
          latestThreadUsageById.set(
            event.providerThread.id,
            event.providerThread.contextUsage ?? null,
          );
          return event;
        }

        case "turn_item.updated": {
          const item = event.turnItem;
          const turnId =
            item.providerTurnId ??
            (item.providerThreadId != null
              ? activeTurnByThread.get(item.providerThreadId)
              : undefined) ??
            (item.nodeId != null ? activeTurnByNode.get(item.nodeId) : undefined);
          if (turnId === undefined) return event;
          const state = turns.get(turnId);
          if (state === undefined) return event;

          if (item.type === "assistant_message" || item.type === "reasoning") {
            if (state.activeToolIds.size === 0 && state.segmentStartMs === null) {
              state.segmentStartMs = dateTimeMillis(item.startedAt, nowMs);
            }
            if (typeof item.text === "string") {
              recordOutputObservation(state, `item:${item.id}`, item.text.length, nowMs);
            }
          } else if (isToolLifecycleItemType(item.type)) {
            if (isOrchestrationV2WorkActive(item.status)) {
              if (!state.activeToolIds.has(item.id)) {
                flushOpenSegment(state);
                state.activeToolIds.add(item.id);
              }
            } else if (state.activeToolIds.delete(item.id) && state.activeToolIds.size === 0) {
              state.segmentStartMs = nowMs;
              state.segmentFirstOutputMs = null;
              state.segmentLastOutputMs = null;
            }
          }
          return event;
        }

        case "message.updated": {
          const message = event.message;
          if (message.role !== "assistant") return event;
          const turnId =
            (message.nodeId != null ? activeTurnByNode.get(message.nodeId) : undefined) ??
            (activeTurnByThread.size === 1 ? activeTurnByThread.values().next().value : undefined);
          if (turnId === undefined) return event;
          const state = turns.get(turnId);
          if (state === undefined) return event;
          if (state.activeToolIds.size === 0 && state.segmentStartMs === null) {
            state.segmentStartMs = dateTimeMillis(message.createdAt, nowMs);
          }
          if (typeof message.text === "string") {
            recordOutputObservation(state, `msg:${message.id}`, message.text.length, nowMs);
          }
          return event;
        }

        case "provider_turn.updated": {
          const turn = event.providerTurn;
          const terminal = isTerminalTurnStatus(turn.status);
          const startedAtMs = terminal ? dateTimeMillis(turn.startedAt, nowMs) : nowMs;
          const state = ensureTurnState(turn.id, turn.providerThreadId, startedAtMs);
          if (turn.tokenUsage !== undefined) {
            state.latestTokenUsage = turn.tokenUsage;
          }
          if (!terminal) {
            activeTurnByThread.set(turn.providerThreadId, turn.id);
            if (turn.nodeId != null) activeTurnByNode.set(turn.nodeId, turn.id);
            return event;
          }

          if (activeTurnByThread.get(turn.providerThreadId) === turn.id) {
            activeTurnByThread.delete(turn.providerThreadId);
          }
          if (turn.nodeId != null && activeTurnByNode.get(turn.nodeId) === turn.id) {
            activeTurnByNode.delete(turn.nodeId);
          }
          flushOpenSegment(state);
          turns.delete(turn.id);

          const { prefillTokens, decodeTokens } = extractObservedTokenCounts(
            turn,
            state,
            latestThreadUsageById.get(turn.providerThreadId) ?? null,
          );
          const observedThroughput = buildTurnThroughput({
            prefillTokens,
            prefillDurationMs: state.accumulatedPrefillMs,
            decodeTokens,
            decodeDurationMs: state.accumulatedDecodeMs,
            timingSource: "observed",
          });
          const merged = mergeNativeAndObservedThroughput(turn.throughput, observedThroughput);
          if (merged === undefined || merged === turn.throughput) {
            return event;
          }
          return {
            ...event,
            providerTurn: {
              ...turn,
              throughput: merged,
            },
          };
        }

        default:
          return event;
      }
    },
  };
}
