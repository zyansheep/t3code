import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  annotationWeaveCacheKey,
  createAnnotationWeaveController,
  isWeaveCandidate,
  type AnnotationWeaveOutcome,
} from "./annotationWeave.ts";

const ENV = EnvironmentId.make("env-local");
const SAMPLE = "The build passes now, and the cache is clean after running the checks.";

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

describe("annotationWeave", () => {
  it("skips short messages and messages that already carry annotation markup", () => {
    expect(isWeaveCandidate("Too short.")).toBe(false);
    expect(isWeaveCandidate(SAMPLE)).toBe(true);
    expect(isWeaveCandidate(`${SAMPLE} <abbr title="now">ima</abbr>`)).toBe(false);
    expect(isWeaveCandidate(`${SAMPLE} <span data-jw="en" data-on="0">x</span>`)).toBe(false);
  });

  it("runs fast then full once, notifies subscribers, and caches the upgraded result", async () => {
    const calls: Array<{ mode: string | undefined; session: string | undefined }> = [];
    let resolveFull!: (outcome: AnnotationWeaveOutcome) => void;
    const controller = createAnnotationWeaveController({
      weave: async (_env, input) => {
        calls.push({ mode: input.mode, session: input.session });
        if (input.mode === "fast") {
          return {
            ok: true,
            value: {
              text: `${SAMPLE} <abbr data-on="0" data-en="now" title="now">fast</abbr>`,
              woven: true,
              phase: "sure",
            },
          };
        }
        return await new Promise<AnnotationWeaveOutcome>((resolve) => {
          resolveFull = resolve;
        });
      },
    });

    const key = annotationWeaveCacheKey(ENV, "thread-1", SAMPLE);
    const seen: Array<string | undefined> = [];
    const unsubscribe = controller.subscribe(key, () => seen.push(controller.get(key)));

    controller.ensure(ENV, "thread-1", SAMPLE);
    // Duplicate concurrent ensure calls share the in-flight request.
    controller.ensure(ENV, "thread-1", SAMPLE);
    await flushMicrotasks();

    expect(calls).toEqual([
      { mode: "fast", session: "thread-1" },
      { mode: "full", session: "thread-1" },
    ]);
    expect(seen).toEqual([`${SAMPLE} <abbr data-on="0" data-en="now" title="now">fast</abbr>`]);

    resolveFull({
      ok: true,
      value: {
        text: `${SAMPLE} <abbr data-on="0" data-en="now" title="now">full</abbr>`,
        woven: true,
        phase: "full",
        model: "claude-haiku-5-5",
      },
    });
    await flushMicrotasks();

    expect(controller.get(key)).toBe(
      `${SAMPLE} <abbr data-on="0" data-en="now" title="now">full</abbr>`,
    );
    // Subsequent ensure hits the full cache with no new RPC.
    controller.ensure(ENV, "thread-1", SAMPLE);
    await flushMicrotasks();
    expect(calls).toHaveLength(2);
    unsubscribe();
  });

  it("stops after fast when the collector already returned a full or off phase", async () => {
    const calls: Array<string | undefined> = [];
    const controller = createAnnotationWeaveController({
      weave: async (_env, input) => {
        calls.push(input.mode);
        return {
          ok: true,
          value: { text: SAMPLE, woven: false, phase: "off" },
        };
      },
    });

    controller.ensure(ENV, "thread-off", SAMPLE);
    await flushMicrotasks();
    expect(calls).toEqual(["fast"]);
    expect(controller.get(annotationWeaveCacheKey(ENV, "thread-off", SAMPLE))).toBe(SAMPLE);
  });

  it("clears thread cache and blocks weaving while a thread is turned off", async () => {
    let calls = 0;
    const controller = createAnnotationWeaveController({
      weave: async (_env, input) => {
        calls += 1;
        return {
          ok: true,
          value: {
            text: `${input.text} <abbr data-on="0" data-en="now" title="now">full</abbr>`,
            woven: true,
            phase: "full",
          },
        };
      },
    });

    const key = annotationWeaveCacheKey(ENV, "thread-2", SAMPLE);
    controller.ensure(ENV, "thread-2", SAMPLE);
    await flushMicrotasks();
    expect(controller.get(key)).toContain("full");
    expect(calls).toBe(1);

    controller.setThreadOff("thread-2", true);
    expect(controller.isThreadOff("thread-2")).toBe(true);
    expect(controller.get(key)).toBeUndefined();

    // Turning off prevents new weave calls for that thread.
    controller.ensure(ENV, "thread-2", SAMPLE);
    await flushMicrotasks();
    expect(calls).toBe(1);

    // Turning back on allows weaving again.
    controller.setThreadOff("thread-2", false);
    controller.ensure(ENV, "thread-2", SAMPLE);
    await flushMicrotasks();
    expect(calls).toBe(2);
    expect(controller.get(key)).toContain("full");
  });
});
