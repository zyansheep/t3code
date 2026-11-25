import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});
describe("Codex disk space context", () => {
  it("carries free space in an entry of its own, apart from the runtime note", () => {
    const context = buildCodexAdditionalContext({ model: "gpt-6.1-sol" }, true, [
      { path: "/tmp", freeBytes: 12e9 },
    ]);

    NodeAssert.match(
      context.t3_code_disk_space!.value,
      /Free disk space now: 12 GB on \/tmp\. That is low\./,
    );
    NodeAssert.doesNotMatch(context.t3_code_runtime!.value, /disk_space/);
  });

  it("leaves the entry out when the space can't be read", () => {
    const context = buildCodexAdditionalContext({ model: "gpt-6.1-sol" }, true, []);

    NodeAssert.equal(context.t3_code_disk_space, undefined);
  });
});
