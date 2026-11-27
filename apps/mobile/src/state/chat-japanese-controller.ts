import type {
  AnnotationEnglish,
  AnnotationIntensity,
  AnnotationStatus,
} from "@t3tools/contracts/annotationInteractions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { annotationStatusAtom } from "./chat-japanese-view";

const REFRESH_MS = 5 * 60_000;
const RETRY_MS = 10_000;
// setTimeout fires at once beyond a signed 32-bit delay.
const MAX_TIMEOUT_MS = 2_147_483_647;

interface Watched {
  settledAt: number;
  inFlight: boolean;
  attemptedAt: number;
  expiry: ReturnType<typeof setTimeout> | null;
  levelExpiry: ReturnType<typeof setTimeout> | null;
  sentenceExpiry: ReturnType<typeof setTimeout> | null;
  /** Presses applied so far: a status read that started before the latest one is out of date when it answers. */
  presses: number;
}

export type ChatJapaneseChange<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly reason: string };

export type ChatJapaneseRpcOutcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly reason: string | null };

export interface ChatJapaneseControllerDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly getStatus: (
    environmentId: EnvironmentId,
  ) => Promise<ChatJapaneseRpcOutcome<AnnotationStatus>>;
  readonly setEnglish: (
    environmentId: EnvironmentId,
    input: {
      readonly on: boolean;
      readonly contexts: ReadonlyArray<{ readonly view: string; readonly context: string }>;
    },
  ) => Promise<ChatJapaneseRpcOutcome<AnnotationEnglish>>;
  readonly adjustIntensity: (
    environmentId: EnvironmentId,
    input: { readonly step: 1 | -1; readonly surface?: "sentences" },
  ) => Promise<ChatJapaneseRpcOutcome<AnnotationIntensity>>;
  readonly subscribeAppActive: (onActive: () => void) => () => void;
  readonly glossContextsOnScreen: () => ReadonlyArray<{
    readonly view: string;
    readonly context: string;
  }>;
}

export function createChatJapaneseController(deps: ChatJapaneseControllerDeps) {
  const watched = new Map<EnvironmentId, Watched>();
  let stopWakeups: (() => void) | undefined;

  function entry(environmentId: EnvironmentId): Watched {
    let watch = watched.get(environmentId);
    if (!watch) {
      watch = {
        settledAt: 0,
        inFlight: false,
        attemptedAt: 0,
        expiry: null,
        levelExpiry: null,
        sentenceExpiry: null,
        presses: 0,
      };
      watched.set(environmentId, watch);
    }
    return watch;
  }

  /**
   * Stores a status and, without waiting for the next refresh, turns English only off and each level back to normal
   * locally when they end, so chat renders as the collector has it.
   */
  function setStatus(environmentId: EnvironmentId, status: AnnotationStatus | null) {
    const watch = entry(environmentId);
    if (watch.expiry) clearTimeout(watch.expiry);
    if (watch.levelExpiry) clearTimeout(watch.levelExpiry);
    if (watch.sentenceExpiry) clearTimeout(watch.sentenceExpiry);
    watch.expiry = null;
    watch.levelExpiry = null;
    watch.sentenceExpiry = null;
    for (const dial of ["intensity", "sentences"] as const) {
      const level = status?.[dial];
      if (!status || !level || level.level === 0 || level.until <= 0) continue;
      const left = level.until - Date.now();
      const timer = dial === "intensity" ? "levelExpiry" : "sentenceExpiry";
      if (left <= 0) {
        status = { ...status, [dial]: { level: 0, until: 0 } };
        continue;
      }
      watch[timer] = setTimeout(
        () => {
          watch[timer] = null;
          const current = deps.registry.get(annotationStatusAtom(environmentId));
          if (!current || current[dial]?.until !== level.until) return;
          setStatus(environmentId, { ...current, [dial]: { level: 0, until: 0 } });
        },
        Math.min(left, MAX_TIMEOUT_MS),
      );
    }
    const english = status?.english;
    if (status && english?.on && english.until > 0) {
      const left = english.until - Date.now();
      if (left <= 0) {
        status = { ...status, english: { on: false, until: 0, at: english.at } };
      } else {
        watch.expiry = setTimeout(
          () => {
            watch.expiry = null;
            const current = deps.registry.get(annotationStatusAtom(environmentId));
            if (current?.english.until !== english.until) return;
            setStatus(environmentId, { ...current, english: { ...current.english, on: false } });
          },
          Math.min(left, MAX_TIMEOUT_MS),
        );
      }
    }
    deps.registry.set(annotationStatusAtom(environmentId), status);
  }

  /**
   * Keeps a press's answer over any status read already asked, and, when the status was unknown, reads it at once for
   * the half the press did not answer (English only for a level, the level for English only).
   */
  function applyPress(environmentId: EnvironmentId, status: AnnotationStatus) {
    const watch = entry(environmentId);
    const known = deps.registry.get(annotationStatusAtom(environmentId)) !== null;
    watch.presses += 1;
    setStatus(environmentId, status);
    if (!known) void refreshAnnotationStatus(environmentId);
  }

  /** Reads the status again; a server without a collector clears it, and other failures keep the last one. */
  async function refreshAnnotationStatus(environmentId: EnvironmentId): Promise<void> {
    const watch = entry(environmentId);
    if (watch.inFlight) return;
    watch.inFlight = true;
    watch.attemptedAt = Date.now();
    const presses = watch.presses;
    const result = await deps.getStatus(environmentId);
    watch.inFlight = false;
    // Asked before a press, it may hold the state from before it: read again instead.
    if (watch.presses !== presses) {
      void refreshAnnotationStatus(environmentId);
      return;
    }
    if (result.ok) {
      watch.settledAt = Date.now();
      setStatus(environmentId, result.value);
    } else if (result.reason === "not configured") {
      watch.settledAt = Date.now();
      setStatus(environmentId, null);
    }
  }

  /**
   * Keeps `environmentId`'s status fresh from now on: read now unless it is recent or was just tried, and again each
   * time the app comes back to the foreground.
   */
  function watchAnnotationStatus(environmentId: EnvironmentId): void {
    stopWakeups ??= deps.subscribeAppActive(() => {
      for (const id of watched.keys()) void refreshAnnotationStatus(id);
    });
    const watch = entry(environmentId);
    const now = Date.now();
    if (
      watch.inFlight ||
      now - watch.settledAt < REFRESH_MS ||
      now - watch.attemptedAt < RETRY_MS
    ) {
      return;
    }
    void refreshAnnotationStatus(environmentId);
  }

  /**
   * Turns English only on or off at the collector, sending the messages with glosses on screen when it turns on, and
   * applies the answer to every message at once. Null when the request was interrupted.
   */
  async function setEnglishOnly(
    environmentId: EnvironmentId,
    on: boolean,
  ): Promise<ChatJapaneseChange<AnnotationEnglish> | null> {
    const result = await deps.setEnglish(environmentId, {
      on,
      contexts: on ? deps.glossContextsOnScreen() : [],
    });
    if (!result.ok) {
      return result.reason === null ? null : { ok: false, reason: result.reason };
    }
    const current = deps.registry.get(annotationStatusAtom(environmentId));
    applyPress(environmentId, {
      ...current,
      intensity: current?.intensity ?? { level: 0, until: 0 },
      english: result.value,
    });
    return { ok: true, value: result.value };
  }

  /** Steps the word level (`chat`) or the sentence level (`sentences`) by one through the collector and keeps its answer. */
  async function stepAnnotationLevel(
    environmentId: EnvironmentId,
    step: 1 | -1,
    surface: "chat" | "sentences" = "chat",
  ): Promise<ChatJapaneseChange<AnnotationIntensity> | null> {
    const result = await deps.adjustIntensity(
      environmentId,
      surface === "chat" ? { step } : { step, surface },
    );
    if (!result.ok) {
      return result.reason === null ? null : { ok: false, reason: result.reason };
    }
    const current = deps.registry.get(annotationStatusAtom(environmentId));
    const english = current?.english ?? { on: false, until: 0, at: 0 };
    applyPress(
      environmentId,
      surface === "chat"
        ? { ...current, english, intensity: result.value }
        : {
            ...current,
            english,
            intensity: current?.intensity ?? result.value,
            sentences: result.value,
          },
    );
    return { ok: true, value: result.value };
  }

  return {
    watchAnnotationStatus,
    setEnglishOnly,
    stepAnnotationLevel,
  };
}
