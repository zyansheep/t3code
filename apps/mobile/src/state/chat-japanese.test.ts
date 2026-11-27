import type {
  AnnotationEnglish,
  AnnotationIntensity,
  AnnotationStatus,
} from "@t3tools/contracts/annotationInteractions";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createChatJapaneseController,
  type ChatJapaneseRpcOutcome,
} from "./chat-japanese-controller";
import { annotationStatusAtom } from "./chat-japanese-view";

const NOW = 1_800_000_000_000;
const FAR = NOW + 3_600_000;
const status = (level: number, english: boolean): AnnotationStatus => ({
  intensity: { level, until: level === 0 ? 0 : FAR },
  english: { on: english, until: english ? FAR : 0, at: 0 },
});

function createHarness() {
  const registry = AtomRegistry.make();
  const pending: Array<{
    readonly tag: string;
    readonly request: unknown;
    readonly answer: (value: unknown) => void;
  }> = [];

  const enqueue = <A>(tag: string, request: unknown): Promise<ChatJapaneseRpcOutcome<A>> =>
    new Promise((resolve) => {
      pending.push({
        tag,
        request,
        answer: (value) => resolve({ ok: true, value: value as A }),
      });
    });

  const controller = createChatJapaneseController({
    registry,
    getStatus: (environmentId) =>
      enqueue<AnnotationStatus>(WS_METHODS.serverGetAnnotationStatus, {
        environmentId,
        input: {},
      }),
    setEnglish: (environmentId, input) =>
      enqueue<AnnotationEnglish>(WS_METHODS.serverSetAnnotationEnglish, {
        environmentId,
        input,
      }),
    adjustIntensity: (environmentId, input) =>
      enqueue<AnnotationIntensity>(WS_METHODS.serverAdjustAnnotationIntensity, {
        environmentId,
        input,
      }),
    subscribeAppActive: () => () => undefined,
    glossContextsOnScreen: () => [],
  });

  /** Answers the oldest request with `tag`. */
  async function answer(tag: string, value: unknown) {
    const index = pending.findIndex((request) => request.tag === tag);
    expect(index).not.toBe(-1);
    const [request] = pending.splice(index, 1);
    request!.answer(value);
    // Lets the answer's handling, a few awaits deep, run.
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
  }

  return { registry, pending, answer, ...controller };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("chat Japanese status and presses", () => {
  it("drops a status read asked before a press, and reads again", async () => {
    const h = createHarness();
    const environmentId = EnvironmentId.make("env-stale");
    h.registry.set(annotationStatusAtom(environmentId), status(0, false));
    h.watchAnnotationStatus(environmentId);
    const press = h.stepAnnotationLevel(environmentId, 1);
    await h.answer(WS_METHODS.serverAdjustAnnotationIntensity, { level: 1, until: FAR });
    await expect(press).resolves.toEqual({ ok: true, value: { level: 1, until: FAR } });
    // The read asked before the press answers with the level from before it.
    await h.answer(WS_METHODS.serverGetAnnotationStatus, status(0, false));
    expect(h.registry.get(annotationStatusAtom(environmentId))?.intensity.level).toBe(1);
    await h.answer(WS_METHODS.serverGetAnnotationStatus, status(1, false));
    expect(h.registry.get(annotationStatusAtom(environmentId))?.intensity.level).toBe(1);
    h.registry.dispose();
  });

  it("keeps a press made before the status was known, and reads English only at once", async () => {
    const h = createHarness();
    const environmentId = EnvironmentId.make("env-unknown");
    const press = h.stepAnnotationLevel(environmentId, -1);
    await h.answer(WS_METHODS.serverAdjustAnnotationIntensity, { level: -1, until: FAR });
    await press;
    expect(h.registry.get(annotationStatusAtom(environmentId))).toEqual(status(-1, false));
    await h.answer(WS_METHODS.serverGetAnnotationStatus, status(-1, true));
    expect(h.registry.get(annotationStatusAtom(environmentId))).toEqual(status(-1, true));
    h.registry.dispose();
  });

  it("steps the sentences on their own, keeps them through English only, and ends each when its time is up", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(NOW);
    const h = createHarness();
    const environmentId = EnvironmentId.make("env-sentences");
    h.registry.set(annotationStatusAtom(environmentId), {
      ...status(1, false),
      sentences: { level: 0, until: 0 },
    });
    const press = h.stepAnnotationLevel(environmentId, -1, "sentences");
    expect(h.pending.at(-1)).toMatchObject({
      tag: WS_METHODS.serverAdjustAnnotationIntensity,
      request: { environmentId, input: { step: -1, surface: "sentences" } },
    });
    await h.answer(WS_METHODS.serverAdjustAnnotationIntensity, { level: -1, until: NOW + 1_000 });
    await expect(press).resolves.toEqual({ ok: true, value: { level: -1, until: NOW + 1_000 } });
    const english = h.setEnglishOnly(environmentId, true);
    await h.answer(WS_METHODS.serverSetAnnotationEnglish, { on: true, until: FAR, at: NOW });
    await english;
    expect(h.registry.get(annotationStatusAtom(environmentId))).toEqual({
      intensity: { level: 1, until: FAR },
      english: { on: true, until: FAR, at: NOW },
      sentences: { level: -1, until: NOW + 1_000 },
    });
    vi.advanceTimersByTime(1_000);
    expect(h.registry.get(annotationStatusAtom(environmentId))?.sentences).toEqual({
      level: 0,
      until: 0,
    });
    expect(h.registry.get(annotationStatusAtom(environmentId))?.intensity.level).toBe(1);
    h.registry.dispose();
  });
});
