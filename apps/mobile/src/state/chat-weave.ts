import { useAtomValue } from "@effect/atom-react";
import {
  annotationWeaveCacheKey,
  createAnnotationWeaveController,
  isWeaveCandidate,
} from "@t3tools/client-runtime/annotation-weave";
import type { AnnotationWeaveInput } from "@t3tools/contracts/annotationInteractions";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useSyncExternalStore } from "react";

import { ENGLISH_ONLY_LEVEL } from "../lib/markdownLevels";
import {
  annotationStatusAtom,
  chatJapaneseLevelAtom,
  chatJapaneseSentenceLevelAtom,
  englishOnlyAtom,
} from "./chat-japanese-view";

// Dynamically load the RPC runtime once when a collector is active, preserving ThreadFeed's lazy startup boundary.
let mobileWeaveRuntimePromise: Promise<{
  readonly weave: (
    environmentId: EnvironmentId,
    input: AnnotationWeaveInput,
  ) => Promise<
    | {
        readonly ok: true;
        readonly value: import("@t3tools/contracts/annotationInteractions").AnnotationWeaveResult;
      }
    | { readonly ok: false }
  >;
}> | null = null;

function loadMobileWeaveRuntime() {
  mobileWeaveRuntimePromise ??= Promise.all([
    import("@t3tools/contracts/rpc"),
    import("@t3tools/client-runtime/state/runtime"),
    import("../connection/runtime"),
    import("./atom-registry"),
  ]).then(
    ([
      { WS_METHODS },
      { createEnvironmentRpcCommand, runAtomCommand },
      { connectionAtomRuntime },
      { appAtomRegistry },
    ]) => {
      const weaveCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
        label: "environment-data:annotations:weave",
        tag: WS_METHODS.serverWeaveAnnotation,
      });
      return {
        weave: async (environmentId: EnvironmentId, input: AnnotationWeaveInput) => {
          const result = await runAtomCommand(
            appAtomRegistry,
            weaveCommand,
            { environmentId, input },
            { reportFailure: false, reportDefect: false },
          );
          return result._tag === "Success"
            ? ({ ok: true, value: result.value } as const)
            : ({ ok: false } as const);
        },
      };
    },
  );
  return mobileWeaveRuntimePromise;
}

async function runWeaveRpc(environmentId: EnvironmentId, input: AnnotationWeaveInput) {
  const runtime = await loadMobileWeaveRuntime();
  return runtime.weave(environmentId, input);
}

const mobileWeaveController = createAnnotationWeaveController({
  weave: runWeaveRpc,
});

/** Post-hoc woven markdown for a finished mobile assistant reply when the environment's server has a collector. */
export function useWovenMobileMarkdown(input: {
  readonly text: string;
  readonly streaming: boolean;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): string {
  const status = useAtomValue(annotationStatusAtom(input.environmentId));
  const englishOnly = useAtomValue(englishOnlyAtom(input.environmentId));
  const wordLevel = useAtomValue(chatJapaneseLevelAtom(input.environmentId));
  const sentenceLevel = useAtomValue(chatJapaneseSentenceLevelAtom(input.environmentId));

  const active =
    !input.streaming &&
    status !== null &&
    !englishOnly &&
    !(wordLevel === ENGLISH_ONLY_LEVEL && sentenceLevel === ENGLISH_ONLY_LEVEL) &&
    isWeaveCandidate(input.text);

  const key = annotationWeaveCacheKey(input.environmentId, input.threadId, input.text);
  const woven = useSyncExternalStore(
    (listener) => mobileWeaveController.subscribe(key, listener),
    () => mobileWeaveController.get(key),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers cached post-hoc weaving once an assistant reply finishes streaming
  useEffect(() => {
    if (active) {
      mobileWeaveController.ensure(input.environmentId, input.threadId, input.text);
    }
  }, [active, input.environmentId, input.threadId, input.text]);

  return active && woven !== undefined ? woven : input.text;
}
