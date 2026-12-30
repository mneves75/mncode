import { describe, expect, it } from "vite-plus/test";

import {
  filterOpenKodoModelsForHarness,
  parseOpenKodoCatalogPayload,
  toOpenKodoServerModels,
} from "./catalog.ts";

const MODELS_PAYLOAD = {
  data: [
    {
      id: "claude-sonnet-5-6",
      name: "Claude Sonnet 5.6",
      context_length: 1_000_000,
      max_output_tokens: 64_000,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      reasoning: { efforts: ["low", "medium", "high"], supported: true },
    },
    {
      id: "deepseek-v4.1-flash-1214",
      name: "DeepSeek V4.1 Flash 1214",
      context_length: 1_000_000,
      max_output_tokens: 393_216,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      reasoning_efforts: ["none", "low", "high", "max"],
    },
    {
      id: "gpt-6.3-astra",
      name: "GPT 6.3 Astra",
      context_length: 1_052_672,
      max_completion_tokens: 128_000,
      architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      reasoning_efforts: ["low", "medium", "high", "xhigh", "max"],
    },
    {
      id: "kling-3.0",
      name: "Kling 3.0",
      context_length: 1_000_000,
    },
    {
      id: "qwen-image-3.0",
      name: "Qwen Image 3.0",
      context_length: 1_000_000,
      max_output_tokens: 4096,
    },
  ],
};

const PUBLIC_PAYLOAD = {
  models: [
    {
      code: "claude-sonnet-5-6",
      provider: "anthropic",
      kind: "chat",
      is_active: true,
      capabilities: ["text", "vision", "tools", "anthropic"],
    },
    {
      code: "deepseek-v4.1-flash-1214",
      provider: "deepseek",
      kind: "chat",
      is_active: true,
      capabilities: ["text", "vision", "tools", "responses", "anthropic"],
    },
    {
      code: "gpt-6.3-astra",
      provider: "openai",
      kind: "chat",
      is_active: true,
      capabilities: ["text", "vision", "tools", "responses"],
    },
    {
      code: "kling-3.0",
      provider: "kling",
      kind: "video",
      is_active: true,
    },
    {
      code: "qwen-image-3.0",
      provider: "qwen",
      kind: "image",
      is_active: true,
    },
  ],
};

describe("parseOpenKodoCatalogPayload", () => {
  it("filters out image and video models via public catalog and keeps chat metadata", () => {
    const models = parseOpenKodoCatalogPayload(MODELS_PAYLOAD, PUBLIC_PAYLOAD);
    expect(models.map((m) => m.id)).toEqual([
      "claude-sonnet-5-6",
      "deepseek-v4.1-flash-1214",
      "gpt-6.3-astra",
    ]);
    expect(models[0]).toMatchObject({
      subProvider: "Anthropic",
      contextWindow: 1_000_000,
      maxOutputTokens: 64_000,
      images: true,
      supportsAnthropic: true,
      supportsResponses: false,
      reasoningEfforts: ["low", "medium", "high"],
    });
    expect(models[1]).toMatchObject({
      subProvider: "DeepSeek",
      images: true,
      supportsAnthropic: true,
      supportsResponses: true,
      reasoningEfforts: ["none", "low", "high", "max"],
    });
    expect(models[2]).toMatchObject({
      subProvider: "OpenAI",
      maxOutputTokens: 128_000,
      supportsAnthropic: false,
      supportsResponses: true,
    });
  });

  it("falls back to output token / reasoning presence when public catalog is absent", () => {
    const models = parseOpenKodoCatalogPayload(MODELS_PAYLOAD, undefined);
    expect(models.map((m) => m.id)).toEqual([
      "claude-sonnet-5-6",
      "deepseek-v4.1-flash-1214",
      "gpt-6.3-astra",
      "qwen-image-3.0",
    ]);
  });

  it("filters models and reasoning efforts per harness and merges custom models", () => {
    const models = parseOpenKodoCatalogPayload(MODELS_PAYLOAD, PUBLIC_PAYLOAD);
    expect(filterOpenKodoModelsForHarness(models, "pi").map((m) => m.id)).toHaveLength(3);
    expect(filterOpenKodoModelsForHarness(models, "opencode").map((m) => m.id)).toHaveLength(3);
    expect(filterOpenKodoModelsForHarness(models, "claudeAgent").map((m) => m.id)).toEqual([
      "claude-sonnet-5-6",
      "deepseek-v4.1-flash-1214",
    ]);
    expect(filterOpenKodoModelsForHarness(models, "codex").map((m) => m.id)).toEqual([
      "deepseek-v4.1-flash-1214",
      "gpt-6.3-astra",
    ]);
    expect(
      filterOpenKodoModelsForHarness(
        models.filter((m) => m.id === "gpt-6.3-astra"),
        "claudeAgent",
      ),
    ).toEqual([]);
    expect(
      filterOpenKodoModelsForHarness(
        models.filter((m) => m.id === "claude-sonnet-5-6"),
        "codex",
      ),
    ).toEqual([]);
    const withoutPublic = parseOpenKodoCatalogPayload(MODELS_PAYLOAD, undefined);
    expect(filterOpenKodoModelsForHarness(withoutPublic, "claudeAgent").map((m) => m.id)).toEqual(
      withoutPublic.map((m) => m.id),
    );
    expect(filterOpenKodoModelsForHarness(withoutPublic, "codex").map((m) => m.id)).toEqual(
      withoutPublic.map((m) => m.id),
    );

    const claudeModels = toOpenKodoServerModels(
      filterOpenKodoModelsForHarness(models, "claudeAgent"),
      "claudeAgent",
      [{ slug: "custom-model", name: "Custom Model" }, { slug: "claude-sonnet-5-6" }],
    );
    expect(claudeModels.map((m) => m.slug)).toEqual([
      "claude-sonnet-5-6",
      "deepseek-v4.1-flash-1214",
      "custom-model",
    ]);
    const dsDescriptor = claudeModels[1]?.capabilities?.optionDescriptors?.[0];
    expect(dsDescriptor?.type).toBe("select");
    if (dsDescriptor?.type === "select") {
      expect(dsDescriptor.options.map((o) => o.id)).toEqual(["low", "high", "max"]);
    }
  });
});
