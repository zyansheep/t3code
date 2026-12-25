import type {
  AnnotationWeaveInput,
  AnnotationWeaveResult,
} from "@t3tools/contracts/annotationInteractions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export type AnnotationWeaveOutcome =
  | { readonly ok: true; readonly value: AnnotationWeaveResult }
  | { readonly ok: false };

export interface AnnotationWeaveDeps {
  readonly weave: (
    environmentId: EnvironmentId,
    input: AnnotationWeaveInput,
  ) => Promise<AnnotationWeaveOutcome>;
}

const ALREADY_ANNOTATED = /<abbr\b|\sdata-(?:on|jw)=/iu;
const MIN_WEAVE_LENGTH = 20;
const MAX_WEAVE_LENGTH = 100_000;
const MAX_CLIENT_CACHE = 500;

/** Whether a finished assistant reply should be sent for post-hoc weaving. */
export function isWeaveCandidate(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.length >= MIN_WEAVE_LENGTH &&
    text.length <= MAX_WEAVE_LENGTH &&
    !ALREADY_ANNOTATED.test(text)
  );
}

/** Stable cache key for one message on one environment and thread. */
export function annotationWeaveCacheKey(
  environmentId: EnvironmentId,
  session: string | undefined,
  text: string,
): string {
  return `${environmentId}\u0000${session ?? ""}\u0000${text}`;
}

interface CacheEntry {
  readonly text: string;
  readonly phase: "sure" | "full";
}

export interface AnnotationWeaveController {
  readonly get: (key: string) => string | undefined;
  readonly subscribe: (key: string, listener: () => void) => () => void;
  readonly ensure: (
    environmentId: EnvironmentId,
    session: string | undefined,
    text: string,
  ) => void;
  readonly isThreadOff: (threadId: string) => boolean;
  readonly subscribeThreadOff: (threadId: string, listener: () => void) => () => void;
  readonly setThreadOff: (threadId: string, off: boolean) => void;
}

/**
 * Shared post-hoc weaving controller for desktop, web and mobile: runs a fast sure-swap pass first for instant
 * feedback, upgrades in the background with the full sidecar pass (unsure swaps + sentence twins), caches bounded
 * results in memory, deduplicates concurrent requests, and tracks per-thread off toggles.
 */
export function createAnnotationWeaveController(
  deps: AnnotationWeaveDeps,
): AnnotationWeaveController {
  const cache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<void>>();
  const failed = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  const threadOff = new Map<string, boolean>();
  const threadListeners = new Map<string, Set<() => void>>();

  const notifyKey = (key: string) => {
    const set = listeners.get(key);
    if (!set) return;
    for (const listener of set) listener();
  };

  const notifyThread = (threadId: string) => {
    const set = threadListeners.get(threadId);
    if (!set) return;
    for (const listener of set) listener();
  };

  const put = (key: string, entry: CacheEntry) => {
    const current = cache.get(key);
    if (current?.phase === "full" && entry.phase !== "full") return;
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > MAX_CLIENT_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    notifyKey(key);
  };

  const get = (key: string): string | undefined => cache.get(key)?.text;

  const subscribe = (key: string, listener: () => void) => {
    let set = listeners.get(key);
    if (!set) {
      set = new Set();
      listeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) listeners.delete(key);
    };
  };

  const ensure = (environmentId: EnvironmentId, session: string | undefined, text: string) => {
    if (!isWeaveCandidate(text)) return;
    if (session !== undefined && threadOff.get(session) === true) return;
    const key = annotationWeaveCacheKey(environmentId, session, text);
    if (cache.get(key)?.phase === "full" || inflight.has(key) || failed.has(key)) return;

    const task = (async () => {
      const base = session === undefined ? { text } : { text, session };
      if (!cache.has(key)) {
        const fast = await deps.weave(environmentId, { ...base, mode: "fast" });
        if (session !== undefined && threadOff.get(session) === true) return;
        if (fast.ok) {
          if (fast.value.phase === "off") {
            put(key, { text, phase: "full" });
            return;
          }
          if (fast.value.phase === "full" || fast.value.phase === "existing") {
            put(key, { text: fast.value.text, phase: "full" });
            return;
          }
          if (fast.value.woven) {
            put(key, { text: fast.value.text, phase: "sure" });
          }
        }
      }
      const full = await deps.weave(environmentId, { ...base, mode: "full" });
      if (session !== undefined && threadOff.get(session) === true) return;
      if (full.ok) {
        put(key, {
          text: full.value.phase === "off" ? text : full.value.text,
          phase: "full",
        });
      } else {
        failed.add(key);
      }
    })().finally(() => {
      inflight.delete(key);
    });

    inflight.set(key, task);
  };

  const isThreadOff = (threadId: string) => threadOff.get(threadId) === true;

  const subscribeThreadOff = (threadId: string, listener: () => void) => {
    let set = threadListeners.get(threadId);
    if (!set) {
      set = new Set();
      threadListeners.set(threadId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) threadListeners.delete(threadId);
    };
  };

  const setThreadOff = (threadId: string, off: boolean) => {
    if (off) threadOff.set(threadId, true);
    else threadOff.delete(threadId);
    const marker = `\u0000${threadId}\u0000`;
    for (const key of cache.keys()) {
      if (key.includes(marker)) {
        cache.delete(key);
        notifyKey(key);
      }
    }
    for (const key of failed) {
      if (key.includes(marker)) failed.delete(key);
    }
    notifyThread(threadId);
  };

  return { get, subscribe, ensure, isThreadOff, subscribeThreadOff, setThreadOff };
}
