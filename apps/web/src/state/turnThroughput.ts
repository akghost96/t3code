import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveAssistantTurnThroughput,
  deriveThreadThroughputSummary,
  type ThreadThroughputSummary,
} from "@t3tools/client-runtime/state/turn-throughput";
import type {
  EnvironmentId,
  ProviderTurnId,
  RunId,
  ScopedThreadRef,
  ThreadId,
  TurnThroughput,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentThreadDetails } from "./threads";

const EMPTY_THREAD_THROUGHPUT: ThreadThroughputSummary = {
  latest: null,
  session: null,
  timedTurnCount: 0,
};

function throughputEqual(left: TurnThroughput | null, right: TurnThroughput | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.prefillTokens === right.prefillTokens &&
    left.prefillDurationMs === right.prefillDurationMs &&
    left.decodeTokens === right.decodeTokens &&
    left.decodeDurationMs === right.decodeDurationMs &&
    left.timingSource === right.timingSource
  );
}

function summaryEqual(left: ThreadThroughputSummary, right: ThreadThroughputSummary): boolean {
  return (
    left.timedTurnCount === right.timedTurnCount &&
    throughputEqual(left.latest, right.latest) &&
    throughputEqual(left.session, right.session)
  );
}

const emptyAssistantThroughputAtom = Atom.make<TurnThroughput | null>(null).pipe(
  Atom.withLabel("web-assistant-throughput:empty"),
);

const assistantThroughputAtomFamily = Atom.family((key: string) => {
  const target = JSON.parse(key) as {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly providerTurnId: ProviderTurnId | null;
    readonly runId: RunId | null;
  };
  const ref = scopeThreadRef(target.environmentId, target.threadId);
  let previous: TurnThroughput | null = null;
  return Atom.make((get): TurnThroughput | null => {
    const scoped = get(environmentThreadDetails.quietThreadAtom(ref));
    if (scoped === null) return null;
    const next = deriveAssistantTurnThroughput({
      providerTurns: scoped.projection.providerTurns,
      attempts: scoped.projection.attempts,
      providerTurnId: target.providerTurnId,
      runId: target.runId,
    });
    if (throughputEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-assistant-throughput:${key}`));
});

export function useAssistantTurnThroughput(
  input: {
    readonly environmentId: EnvironmentId;
    readonly sourceThreadId: ThreadId;
    readonly providerTurnId: ProviderTurnId | null;
    readonly runId: RunId | null;
  } | null,
): TurnThroughput | null {
  return useAtomValue(
    input === null || (input.providerTurnId === null && input.runId === null)
      ? emptyAssistantThroughputAtom
      : assistantThroughputAtomFamily(
          JSON.stringify({
            environmentId: input.environmentId,
            threadId: input.sourceThreadId,
            providerTurnId: input.providerTurnId,
            runId: input.runId,
          }),
        ),
  );
}

const emptyThreadThroughputAtom = Atom.make<ThreadThroughputSummary>(EMPTY_THREAD_THROUGHPUT).pipe(
  Atom.withLabel("web-thread-throughput:empty"),
);

const threadThroughputAtomFamily = Atom.family((key: string) => {
  const target = JSON.parse(key) as {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  };
  const ref = scopeThreadRef(target.environmentId, target.threadId);
  let previous = EMPTY_THREAD_THROUGHPUT;
  return Atom.make((get): ThreadThroughputSummary => {
    const scoped = get(environmentThreadDetails.quietThreadAtom(ref));
    if (scoped === null) return EMPTY_THREAD_THROUGHPUT;
    const next = deriveThreadThroughputSummary(
      scoped.projection.providerTurns,
      scoped.projection.thread.activeProviderThreadId,
    );
    if (summaryEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-thread-throughput:${key}`));
});

export function useThreadThroughputSummary(ref: ScopedThreadRef | null): ThreadThroughputSummary {
  return useAtomValue(
    ref === null
      ? emptyThreadThroughputAtom
      : threadThroughputAtomFamily(
          JSON.stringify({ environmentId: ref.environmentId, threadId: ref.threadId }),
        ),
  );
}
