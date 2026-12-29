import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import {
  decodeJsonReply,
  fromRunner,
  sanitizePromptSuggestion,
} from "./textGenerationOperations.ts";

const cleanupPromptSentBy = (options?: { readonly enforcesOutputSchema?: boolean }) => {
  let prompt = "";
  const textGeneration = fromRunner(
    "test",
    (request) => {
      prompt = request.prompt;
      return decodeJsonReply(request, "test", '{"transcription":"Hello world."}');
    },
    options,
  );
  return textGeneration
    .generateTranscriptionPostProcessing({
      cwd: "/",
      prompt: "Clean up the transcript.",
      modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
    })
    .pipe(
      Effect.map(() => prompt),
      Effect.runPromise,
    );
};

describe("generateTranscriptionPostProcessing", () => {
  it("asks prompt-only runners for the JSON reply they decode", async () => {
    expect(await cleanupPromptSentBy()).toContain(
      'Return only a JSON object with a single "transcription"',
    );
  });

  it("does not ask for JSON when the runner enforces the output schema", async () => {
    expect(await cleanupPromptSentBy({ enforcesOutputSchema: true })).toBe(
      "Clean up the transcript.",
    );
  });
});

describe("sanitizePromptSuggestion / generatePromptSuggestion", () => {
  it("trims whitespace, strips one matching quote pair, and rejects placeholders/control chars", () => {
    expect(sanitizePromptSuggestion('  "Run the tests"  ')).toBe("Run the tests");
    expect(sanitizePromptSuggestion("\n  Run\tthe   tests\n")).toBe("Run the tests");
    expect(sanitizePromptSuggestion("'Check the diff'")).toBe("Check the diff");
    expect(sanitizePromptSuggestion('"nested "quote""')).toBe('nested "quote"');
    expect(sanitizePromptSuggestion("suggestion")).toBe("");
    expect(sanitizePromptSuggestion('"SUGGESTION"')).toBe("");
    expect(sanitizePromptSuggestion("bad\u0007text")).toBe("");
    expect(sanitizePromptSuggestion("first line\nsecond line")).toBe("");
    expect(sanitizePromptSuggestion("first line\r\nsecond line")).toBe("");
    expect(sanitizePromptSuggestion("first\u2028second")).toBe("");
    expect(sanitizePromptSuggestion("first\u2029second")).toBe("");
    expect(sanitizePromptSuggestion("```ts\nrun()\n```")).toBe("");
    expect(sanitizePromptSuggestion("Run ```npm test```")).toBe("");
    expect(sanitizePromptSuggestion("a".repeat(240))).toBe("a".repeat(240));
    expect(sanitizePromptSuggestion("a".repeat(241))).toBe("");
    expect(sanitizePromptSuggestion("   ")).toBe("");
  });

  it("runs through fromRunner and sanitizes the decoded suggestion", async () => {
    let seenOperation = "";
    let seenPrompt = "";
    const textGeneration = fromRunner("test", (request) => {
      seenOperation = request.operation;
      seenPrompt = request.prompt;
      return decodeJsonReply(request, "test", '{"suggestion":"\\"Run the unit tests\\""}');
    });
    const result = await textGeneration
      .generatePromptSuggestion({
        cwd: "/",
        conversation: "USER:\nFix lint\n\nASSISTANT:\nFixed lint.",
        projectTitle: "mncode",
        modelSelection: { instanceId: ProviderInstanceId.make("test"), model: "test" },
      })
      .pipe(Effect.runPromise);
    expect(seenOperation).toBe("generatePromptSuggestion");
    expect(seenPrompt).toContain("Project: mncode");
    expect(seenPrompt).toContain("Fixed lint.");
    expect(result).toEqual({ suggestion: "Run the unit tests" });
  });
});
