import { assert, describe, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import {
  formatPromptSuggestionContext,
  offerablePromptSuggestion,
  repeatsAttachmentPrompt,
} from "./promptSuggestion.ts";

describe("repeatsAttachmentPrompt", () => {
  it("rejects the attachment-only placeholder after a text-only turn", () => {
    const turn = {
      message: {
        messageId: MessageId.make("message:follow-up"),
        text: "Thanks, now fix the bug.",
        attachments: [],
        createdBy: "user",
        creationSource: "server",
      },
    } as const;
    assert.isTrue(repeatsAttachmentPrompt(turn, ATTACHMENT_ONLY_BOOTSTRAP_PROMPT));
    assert.isTrue(
      repeatsAttachmentPrompt(turn, `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`),
    );
    assert.isTrue(
      repeatsAttachmentPrompt(turn, "[User attached one or more files without additional text.]"),
    );
    assert.isFalse(repeatsAttachmentPrompt(turn, "Run the tests."));
  });
});

describe("formatPromptSuggestionContext", () => {
  it("filters system, reasoning, compaction, and automated agent notices", () => {
    const formatted = formatPromptSuggestionContext([
      { role: "system", text: "System prompt" },
      { role: "reasoning", text: "Internal chain of thought" },
      { role: "user", text: "/compact" },
      { role: "user", text: "Automated wake", createdBy: "agent", creationSource: "server" },
      { role: "user", text: "Refactor auth", createdBy: "user", creationSource: "web" },
      { role: "assistant", text: "Done refactoring auth." },
    ]);
    assert.strictEqual(formatted, "USER:\nRefactor auth\n\nASSISTANT:\nDone refactoring auth.");
  });

  it("prioritizes the most recent messages and marks truncation when older content is dropped", () => {
    const oldUser = "old ".repeat(1000);
    const middleAssistant = "mid ".repeat(1000);
    const latestUser = "Please verify the build";
    const latestAssistant = "The build passed with zero errors.";
    const formatted = formatPromptSuggestionContext([
      { role: "user", text: oldUser },
      { role: "assistant", text: middleAssistant },
      { role: "user", text: latestUser },
      { role: "assistant", text: latestAssistant },
    ]);
    assert.isTrue(formatted.startsWith("[Earlier content truncated]\n\n"));
    assert.isTrue(formatted.endsWith(`USER:\n${latestUser}\n\nASSISTANT:\n${latestAssistant}`));
    assert.isBelow(formatted.length, 8_100);
  });

  it("handles attachment-only prompts, voice attachments, and surrogate-safe truncation", () => {
    const formatted = formatPromptSuggestionContext([
      {
        role: "user",
        text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
        attachments: [
          {
            type: "image",
            id: "att-1",
            name: "screen.png",
            mimeType: "image/png",
            sizeBytes: 120,
          },
          {
            type: "file",
            id: "att-2",
            name: "recording-1700000000000-3200ms.m4a",
            mimeType: "audio/mp4",
            sizeBytes: 400,
          },
        ],
      },
      {
        role: "assistant",
        text: `Summary ${"😀".repeat(2000)}`,
      },
    ]);
    assert.include(formatted, "[Attachments: screen.png, voice message (not transcribed)]");
    assert.notInclude(formatted, ATTACHMENT_ONLY_BOOTSTRAP_PROMPT);
    // No lone UTF-16 surrogates.
    assert.isFalse(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(formatted),
    );
  });
});

describe("offerablePromptSuggestion", () => {
  it("rejects an explanation that there is no suggestion and keeps prompts quoting those words", () => {
    const turn = {
      message: {
        messageId: MessageId.make("message:subtract"),
        text: "Add a subtract function.",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
      inlineContextLength: 0,
      appThread: {
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: ThreadId.make("thread:subtract"),
        },
      },
    } as const;
    for (const explanation of [
      "Next step isn't obvious, so no suggestion.",
      "<system-reminder> is not present; nothing to suggest.",
      "No suggestion.",
    ]) {
      assert.isNull(offerablePromptSuggestion(turn, explanation));
    }
    for (const prompt of [
      "Add a test for when autocomplete returns no suggestions.",
      "List errors only; no suggestions.",
      "Change the empty state to “No matches; no suggestions”",
      'Change the empty state to "No matches; no suggestions".',
      "Use this exact label: No matches; no suggestions.",
    ]) {
      assert.equal(offerablePromptSuggestion(turn, prompt), prompt);
    }
  });
});
