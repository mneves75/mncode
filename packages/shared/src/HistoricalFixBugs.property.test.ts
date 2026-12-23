import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
  modelSelectionsEqual,
  readCustomModelEntries,
  resolveSelectableModel,
  toCustomModelSetting,
  trimMessageText,
  type CustomModelDefinition,
} from "./model.ts";
import {
  buildNewThreadLink,
  parseNewThreadLink,
  promptLinkAppPath,
  sanitizeLinkedPrompt,
  type PromptLinkSourceControl,
} from "./promptLinks.ts";
import {
  applyShellEnvironment,
  extractEnvironmentValues,
  mergePathEntries,
  mergePathValues,
} from "./shell.ts";
import { arb, forAll } from "./testing/propertyCheck.ts";
import {
  formatThreadLink,
  guessThreadLinkRef,
  parseThreadLinkHref,
  replaceThreadLinks,
  threadLinkRefs,
} from "./threadLinks.ts";

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789-_";

const envIdArb = arb.map(arb.string({ minLength: 1, maxLength: 16, alphabet: ID_ALPHABET }), (s) =>
  EnvironmentId.make(`env-${s}`),
);

const threadIdArb = arb.map(
  arb.string({ minLength: 1, maxLength: 18, alphabet: ID_ALPHABET }),
  (s) => ThreadId.make(`thread-${s}`),
);

const titleTokenArb = arb.constantFrom(
  "Fix [auth]",
  "PR [wip] [v2]",
  "array[0]",
  "a\\b",
  "title [with] (parens)",
  "nested [[brackets]]",
  "café",
  "step 1",
  "🚀 launch",
);

const titleArb = arb.map(arb.array(titleTokenArb, { minLength: 1, maxLength: 4 }), (parts) =>
  parts.join(" "),
);

describe("Historical fix regression property tests", () => {
  it("threadLinks: formatThreadLink + replaceThreadLinks preserves square brackets/escapes and ignores code/HTML (cccc: 35/62/45/14/8)", () => {
    forAll(
      arb.record({
        envId: envIdArb,
        threadId: threadIdArb,
        title: titleArb,
        codeWrapper: arb.constantFrom("inline", "fenced_backtick", "fenced_tilde", "html_tag"),
      }),
      ({ envId, threadId, title, codeWrapper }) => {
        const ref = { environmentId: envId, threadId };
        const formatted = formatThreadLink(ref, title);
        const markdown = `See ${formatted} for details.`;

        const refs = threadLinkRefs(markdown, envId);
        expect(refs).toHaveLength(1);
        expect(refs[0]).toEqual(ref);

        const rewritten = replaceThreadLinks(
          markdown,
          (matchedRef, label) => `[RESOLVED:${matchedRef.threadId}:${label ?? ""}]`,
        );
        expect(rewritten).toContain(`[RESOLVED:${threadId}:`);
        expect(rewritten).not.toContain("t3-thread://");

        // Links inside code spans, fenced blocks, or HTML tags must never be rewritten.
        const masked =
          codeWrapper === "inline"
            ? `\`${formatted}\``
            : codeWrapper === "fenced_backtick"
              ? `\`\`\`md\n${formatted}\n\`\`\``
              : codeWrapper === "fenced_tilde"
                ? `~~~\n${formatted}\n~~~`
                : `<a href="https://example.com" title="${formatted}">x</a>`;
        expect(replaceThreadLinks(masked, () => "REWRITTEN")).toBe(masked);
      },
      { runs: 150, seed: 0x49854a },
    );
  });

  it("threadLinks: parseThreadLinkHref & guessThreadLinkRef enforce strict v2 environment scoping (cccc: 8/14)", () => {
    forAll(
      arb.record({
        targetEnv: envIdArb,
        otherEnv: envIdArb,
        rawId: arb.string({ minLength: 1, maxLength: 16, alphabet: ID_ALPHABET }),
        percentColon: arb.boolean(),
      }),
      ({ targetEnv, otherEnv, rawId, percentColon }) => {
        const encodedId = percentColon ? `thread%3A${rawId}` : `thread:${rawId}`;
        const decodedId = `thread:${rawId}`;
        const href = `t3-thread://v2/${targetEnv}/${encodedId}`;
        const parsed = parseThreadLinkHref(href);
        expect(parsed).toEqual({
          environmentId: targetEnv,
          threadId: ThreadId.make(encodedId),
        });

        // Empty thread id or missing path always fails.
        expect(parseThreadLinkHref(`t3-thread://v2/${targetEnv}/`)).toBeNull();
        expect(parseThreadLinkHref("t3-thread://v1/")).toBeNull();

        // guessThreadLinkRef never guesses across environments for v2 links.
        if (parsed !== null) {
          const match = { environmentId: targetEnv, threadId: ThreadId.make(decodedId) };
          expect(guessThreadLinkRef(parsed, [match])).toBeNull();
        }

        // For v1 links, guessThreadLinkRef succeeds iff there is a unique match (written or decoded).
        const v1Parsed = parseThreadLinkHref(`t3-thread://v1/${encodedId}`);
        expect(v1Parsed).toEqual({
          environmentId: null,
          threadId: ThreadId.make(encodedId),
        });
        if (v1Parsed !== null) {
          const single = { environmentId: targetEnv, threadId: ThreadId.make(decodedId) };
          expect(guessThreadLinkRef(v1Parsed, [single])).toEqual(single);
          if (targetEnv !== otherEnv) {
            const ambiguous = [
              { environmentId: targetEnv, threadId: ThreadId.make(decodedId) },
              { environmentId: otherEnv, threadId: ThreadId.make(decodedId) },
            ];
            expect(guessThreadLinkRef(v1Parsed, ambiguous)).toBeNull();
          }
        }
      },
      { runs: 150, seed: 0x49854b },
    );
  });

  it("promptLinks & model: sanitizeLinkedPrompt + trimMessageText preserve first-line indent on multiline code, strip hidden chars, and keep slash commands unindented (cccc: regexes)", () => {
    const hiddenTokens = ["\u200B", "\u200C", "\u202E", "\uFEFF", "\u{E0041}", "\u00AD"];
    const indentArb = arb.constantFrom("  ", "    ", "\t", "  \t");
    const lineArb = arb.string({
      minLength: 1,
      maxLength: 20,
      alphabet: "abcdefghijklmnopqrstuvwxyz0123456789 _():",
    });

    forAll(
      arb.record({
        indent: indentArb,
        firstLine: lineArb,
        secondLine: lineArb,
        hiddenCount: arb.integer(0, 4),
        hiddenIndex: arb.integer(0, hiddenTokens.length - 1),
        newline: arb.constantFrom("\n", "\r\n", "\r", "\u2028", "\u2029"),
      }),
      ({ indent, firstLine, secondLine, hiddenCount, hiddenIndex, newline }) => {
        const cleanFirst = firstLine.trim();
        const cleanSecond = secondLine.trim();
        if (cleanFirst.length === 0 || cleanFirst.startsWith("/") || cleanSecond.length === 0) {
          return;
        }
        const hidden = hiddenTokens[hiddenIndex]!.repeat(hiddenCount);
        const raw = `${newline}${indent}${cleanFirst}${hidden}${newline}  ${cleanSecond}  ${newline}`;
        const sanitized = sanitizeLinkedPrompt(raw);

        expect(sanitized.hiddenCharacters).toBe(hiddenCount);
        expect(sanitized.text.startsWith(`${indent}${cleanFirst}`)).toBe(true);
        expect(sanitized.text).toBe(`${indent}${cleanFirst}\n  ${cleanSecond}`);

        // Emoji ZWJ sequences stay intact while stray ZWJs are stripped and counted.
        const withEmoji = sanitizeLinkedPrompt(`👨‍👩‍👧‍👦\u200D${cleanFirst}`);
        expect(withEmoji.text).toContain("👨‍👩‍👧‍👦");
        expect(withEmoji.hiddenCharacters).toBe(1);

        // Slash commands strip leading indentation even in multiline prompts.
        const slash = trimMessageText(`  /review ${cleanFirst}\n  details`);
        expect(slash.startsWith("/review ")).toBe(true);
      },
      { runs: 150, seed: 0x50019 },
    );
  });

  it("promptLinks: buildNewThreadLink + promptLinkAppPath round-trip through parseNewThreadLink (cccc: 17/9/7)", () => {
    const sourceControl: PromptLinkSourceControl = {
      repository: (url) => ({
        host: "github.com",
        path: url.replace(/^https:\/\/github\.com\//, ""),
        url,
      }),
      pullRequest: () => null,
    };

    forAll(
      arb.record({
        prompt: arb.string({
          minLength: 1,
          maxLength: 40,
          alphabet: "abcdefghijklmnopqrstuvwxyz 0123456789\n",
        }),
        owner: arb.string({
          minLength: 1,
          maxLength: 12,
          alphabet: "abcdefghijklmnopqrstuvwxyz0123456789",
        }),
        repo: arb.string({
          minLength: 1,
          maxLength: 12,
          alphabet: "abcdefghijklmnopqrstuvwxyz0123456789-",
        }),
        provider: arb.constantFrom(null, "codex", "claude", "antigravity"),
        model: arb.constantFrom(null, "gpt-5.4", "claude-opus-4-6"),
      }),
      ({ prompt, owner, repo, provider, model }) => {
        const normalizedPrompt = sanitizeLinkedPrompt(prompt).text;
        if (normalizedPrompt.length === 0) return;

        const repoSlug = `${owner}/${repo.replace(/^-+|-+$/g, "a") || "repo"}`;
        const url = buildNewThreadLink({
          prompt: normalizedPrompt,
          repository: {
            host: "github.com",
            path: repoSlug,
            url: `https://github.com/${repoSlug}`,
          },
          provider,
          model,
        });
        const parsed = parseNewThreadLink(new URL(url).search, sourceControl);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok || parsed.value.kind !== "new") return;
        expect(parsed.value.prompt.text).toBe(normalizedPrompt);
        expect(parsed.value.provider).toBe(provider);
        expect(parsed.value.model).toBe(provider === null ? null : model);
        expect(parsed.value.repository?.path).toBe(repoSlug);

        const appPath = promptLinkAppPath(url);
        expect(appPath).not.toBeNull();
        expect(appPath!.startsWith("/new?")).toBe(true);
        const deepLinkPath = promptLinkAppPath(`t3code://new${new URL(url).search}`);
        expect(deepLinkPath).toBe(appPath);
      },
      { runs: 150, seed: 0x50019b },
    );
  });

  it("model: readCustomModelEntries + toCustomModelSetting round-trip and deduplicate slugs; repeated option IDs preserve precedence (cccc: 24/11/8/7/6)", () => {
    forAll(
      arb.record({
        slugs: arb.array(
          arb.string({
            minLength: 1,
            maxLength: 14,
            alphabet: "abcdefghijklmnopqrstuvwxyz0123456789-.",
          }),
          { minLength: 1, maxLength: 6 },
        ),
        includeCaps: arb.boolean(),
        effortA: arb.constantFrom("low", "medium", "high"),
        effortB: arb.constantFrom("low", "medium", "high"),
      }),
      ({ slugs, includeCaps, effortA, effortB }) => {
        const descriptors: ReadonlyArray<ProviderOptionDescriptor> = [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium" },
              { id: "high", label: "High", isDefault: true },
            ],
          },
        ];
        const rawEntries = slugs.map((slug, idx) => ({
          slug: `  ${slug}  `,
          name: idx % 2 === 0 ? `Display ${slug}` : slug,
          ...(includeCaps ? { capabilities: { optionDescriptors: descriptors } } : {}),
        }));

        const parsed: CustomModelDefinition[] = readCustomModelEntries(rawEntries);
        const uniqueSlugs = new Set(parsed.map((entry) => entry.slug));
        expect(uniqueSlugs.size).toBe(parsed.length);

        const serialized = parsed.map(toCustomModelSetting);
        expect(readCustomModelEntries(serialized)).toEqual(parsed);

        if (parsed.length > 0) {
          const target = parsed[0]!;
          const selectable = parsed.map((entry) => ({
            slug: entry.slug,
            name: entry.name,
          }));
          const codexProvider = ProviderDriverKind.make("codex");
          expect(resolveSelectableModel(codexProvider, target.slug, selectable)).toBe(target.slug);
          expect(resolveSelectableModel(codexProvider, target.name, selectable)).toBe(target.slug);
        }

        // Repeated option IDs: first entry takes precedence, so flipping order when effortA != effortB
        // must never compare equal in modelSelectionsEqual.
        const instanceId = ProviderInstanceId.make("codex");
        const left = {
          instanceId,
          model: "gpt-5.4",
          options: [
            { id: "effort", value: effortA },
            { id: "effort", value: effortB },
          ],
        };
        const right = {
          instanceId,
          model: "gpt-5.4",
          options: [
            { id: "effort", value: effortB },
            { id: "effort", value: effortA },
          ],
        };
        expect(modelSelectionsEqual(left, right)).toBe(effortA === effortB);

        const baseSelection = { instanceId, model: "gpt-5.4" };
        expect(getProviderOptionCurrentValue(descriptors[0], baseSelection, left)).toBe(effortA);
        expect(getProviderOptionCurrentLabel(descriptors[0], baseSelection, left)).toBe(
          effortA === "low" ? "Low" : effortA === "medium" ? "Medium" : "High",
        );
      },
      { runs: 150, seed: 0x47083 },
    );
  });

  it("shell: extractEnvironmentValues keeps PATH entries containing marker text, and mergePathEntries/mergePathValues/applyShellEnvironment preserve uniqueness (cccc: 13/11/6 + regex)", () => {
    const segArb = arb.constantFrom(
      "/usr/local/bin",
      "/opt/homebrew/bin",
      "/Users/test/.local/bin",
      "/opt/tool__T3CODE_ENV_PATH_END__",
      "/tmp/__T3CODE_ENV_PATH_START__",
    );

    forAll(
      arb.record({
        segments: arb.array(segArb, { minLength: 1, maxLength: 6 }),
        extra: arb.array(segArb, { minLength: 0, maxLength: 4 }),
      }),
      ({ segments, extra }) => {
        const pathValue = segments.join(":");
        const output = [
          "__T3CODE_ENV_PATH_START__",
          pathValue,
          "__T3CODE_ENV_PATH_END__",
          "__T3CODE_ENV_HOME_START__",
          "/Users/test",
          "__T3CODE_ENV_HOME_END__",
        ].join("\n");

        const extracted = extractEnvironmentValues(output, ["PATH", "HOME", "MISSING"]);
        expect(extracted.PATH).toBe(pathValue);
        expect(extracted.HOME).toBe("/Users/test");
        expect("MISSING" in extracted).toBe(false);

        const extraPath = extra.join(":");
        const mergedEntries = mergePathEntries(pathValue, extraPath, "darwin");
        expect(mergedEntries).toBeDefined();
        const mergedList = mergedEntries!.split(":");
        expect(new Set(mergedList).size).toBe(mergedList.length);

        const mergedPath = mergePathValues(pathValue, extraPath, "darwin");
        expect(mergedPath).toBe(mergedEntries);

        const targetEnv: NodeJS.ProcessEnv = { PATH: extraPath, EXISTING: "keep" };
        applyShellEnvironment(
          targetEnv,
          { PATH: mergedPath ?? null, LANG: "en_US.UTF-8" },
          "darwin",
        );
        expect(targetEnv.EXISTING).toBe("keep");
        expect(targetEnv.LANG).toBe("en_US.UTF-8");
        expect(targetEnv.PATH).toBe(mergedPath);
      },
      { runs: 150, seed: 0x45420 },
    );
  });
});
