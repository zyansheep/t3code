import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { subscribeAppActive } from "../lib/appState";
import { appAtomRegistry } from "./atom-registry";
import {
  createChatJapaneseController,
  type ChatJapaneseRpcOutcome,
} from "./chat-japanese-controller";
import { annotationStatusAtom } from "./chat-japanese-view";
import { glossContextsOnScreen } from "./gloss-opens";
import { workspaceConnections } from "./workspace";

/**
 * The collector's chat Japanese, as the Z3 Code desktop reads and changes it (apps/web's state/annotationStatus.ts),
 * through each environment's server: whether there is a collector, its level, stepped lighter or heavier for a while,
 * and English only.
 */

const getAnnotationStatus = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:annotations:status",
  tag: WS_METHODS.serverGetAnnotationStatus,
});

// Steps and toggles run one at a time, so the last answer is the current state.
const adjustAnnotationIntensity = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:annotations:intensity",
  tag: WS_METHODS.serverAdjustAnnotationIntensity,
  concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
});

const setAnnotationEnglish = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:annotations:english",
  tag: WS_METHODS.serverSetAnnotationEnglish,
  concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
});

function toOutcome<A>(result: AtomCommandResult<A, unknown>): ChatJapaneseRpcOutcome<A> {
  if (result._tag === "Success") return { ok: true, value: result.value };
  if (isAtomCommandInterrupted(result)) return { ok: false, reason: null };
  const error = squashAtomCommandFailure(result);
  return {
    ok: false,
    reason: error instanceof Error && error.message ? error.message : "request failed",
  };
}

const controller = createChatJapaneseController({
  registry: appAtomRegistry,
  getStatus: async (environmentId) =>
    toOutcome(
      await runAtomCommand(
        appAtomRegistry,
        getAnnotationStatus,
        { environmentId, input: {} },
        { reportFailure: false, reportDefect: false },
      ),
    ),
  setEnglish: async (environmentId, input) =>
    toOutcome(
      await runAtomCommand(
        appAtomRegistry,
        setAnnotationEnglish,
        { environmentId, input: { on: input.on, contexts: [...input.contexts] } },
        { reportFailure: false, reportDefect: false },
      ),
    ),
  adjustIntensity: async (environmentId, input) =>
    toOutcome(
      await runAtomCommand(
        appAtomRegistry,
        adjustAnnotationIntensity,
        { environmentId, input },
        { reportFailure: false, reportDefect: false },
      ),
    ),
  subscribeAppActive,
  glossContextsOnScreen,
});

export const { watchAnnotationStatus, setEnglishOnly, stepAnnotationLevel } = controller;

/**
 * The first connected environment whose server has a collector: the one the review cards come from. Watching the
 * connected environments' statuses is up to whoever shows it (useJapaneseEnvironment).
 */
export const japaneseEnvironmentAtom = Atom.make((get) => {
  for (const environment of get(workspaceConnections.environmentsAtom)) {
    if (!environment.isEnabled || environment.connectionState !== "connected") continue;
    if (get(annotationStatusAtom(environment.environmentId)) !== null) {
      return environment.environmentId;
    }
  }
  return null;
}).pipe(Atom.withLabel("mobile:japanese-environment"));

/** Connected environments, to watch for a collector. */
export const connectedEnvironmentIdsAtom = Atom.make((get) =>
  get(workspaceConnections.environmentsAtom)
    .filter((environment) => environment.isEnabled && environment.connectionState === "connected")
    .map((environment) => environment.environmentId)
    .join("\n"),
).pipe(Atom.withLabel("mobile:connected-environment-ids"));
