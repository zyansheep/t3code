import { useAtomValue } from "@effect/atom-react";
import {
  annotationWeaveCacheKey,
  createAnnotationWeaveController,
  isWeaveCandidate,
} from "@t3tools/client-runtime/annotation-weave";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useSyncExternalStore } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { setAnnotationThread, weaveAnnotation } from "./annotationInteractions";
import {
  annotationStatusAtom,
  chatLevelAtom,
  englishOnlyAtom,
  sentenceLevelAtom,
  watchAnnotationStatus,
} from "./annotationStatus";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";

const weaveController = createAnnotationWeaveController({
  weave: async (environmentId, input) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      weaveAnnotation,
      { environmentId, input },
      { reportFailure: false, reportDefect: false },
    );
    return result._tag === "Success" ? { ok: true, value: result.value } : { ok: false };
  },
});

const EMPTY_SUBSCRIBE = () => () => {};

/** Whether Japanese weaving is turned off for `threadId` in this session. */
export function useThreadJapaneseOff(threadId: ThreadId | undefined): boolean {
  return useSyncExternalStore(
    threadId === undefined
      ? EMPTY_SUBSCRIBE
      : (listener) => weaveController.subscribeThreadOff(threadId, listener),
    () => (threadId === undefined ? false : weaveController.isThreadOff(threadId)),
  );
}

/** Turns Japanese off or back on for one chat thread locally and at the collector. */
export async function toggleThreadJapaneseOff(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  off: boolean,
): Promise<boolean> {
  weaveController.setThreadOff(threadId, off);
  const result = await runAtomCommand(
    appAtomRegistry,
    setAnnotationThread,
    { environmentId, input: { session: threadId, off } },
    { reportFailure: false, reportDefect: false },
  );
  return result._tag === "Success";
}

/**
 * Returns post-hoc woven Japanese markup for a finished assistant reply when this client's server has a Japanese Weave
 * collector configured; streaming replies, plain/short replies, already-annotated replies, and replies in English-only
 * or off threads render as plain English untouched.
 */
export function useWovenAssistantText(input: {
  readonly text: string;
  readonly streaming: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}): string {
  const primaryEnvironmentId = useAtomValue(primaryEnvironmentIdAtom);
  const targetEnvironmentId =
    input.environmentId === null ? null : (primaryEnvironmentId ?? input.environmentId);
  const status = useAtomValue(
    targetEnvironmentId === null ? nullStatusAtom : annotationStatusAtom(targetEnvironmentId),
  );
  const englishOnly = useAtomValue(englishOnlyAtom(targetEnvironmentId));
  const wordLevel = useAtomValue(chatLevelAtom(targetEnvironmentId));
  const sentenceLevel = useAtomValue(sentenceLevelAtom(targetEnvironmentId));
  const threadOff = useThreadJapaneseOff(input.threadId ?? undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the collector's status so plain-English replies can weave post-hoc
  useEffect(() => {
    if (targetEnvironmentId !== null) return watchAnnotationStatus(targetEnvironmentId);
  }, [targetEnvironmentId]);

  const active =
    !input.streaming &&
    targetEnvironmentId !== null &&
    status !== null &&
    !englishOnly &&
    !(wordLevel === -3 && sentenceLevel === -3) &&
    !threadOff &&
    isWeaveCandidate(input.text);

  const session = input.threadId ?? undefined;
  const key =
    targetEnvironmentId === null
      ? null
      : annotationWeaveCacheKey(targetEnvironmentId, session, input.text);

  const woven = useSyncExternalStore(
    key === null ? EMPTY_SUBSCRIBE : (listener) => weaveController.subscribe(key, listener),
    () => (key === null ? undefined : weaveController.get(key)),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers cached post-hoc weaving once an assistant reply finishes streaming
  useEffect(() => {
    if (active && targetEnvironmentId !== null) {
      weaveController.ensure(targetEnvironmentId, session, input.text);
    }
  }, [active, targetEnvironmentId, session, input.text]);

  return active && woven !== undefined ? woven : input.text;
}

const nullStatusAtom = Atom.make<null>(null).pipe(Atom.withLabel("annotation-weave-null-status"));
