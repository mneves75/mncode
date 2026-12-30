import { flattenThemeColor } from "@t3tools/shared/mobileTheme";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { resolveMarkdownFontSizes } from "../../state/preferences.logic.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { colorWithAlpha, useTheme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";
import type { MarkdownStyleVariant } from "./markdownStyle.ts";

const FENCE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  ash: "Shell",
  bash: "Bash",
  "bash-session": "Shell",
  bat: "Batch",
  batch: "Batch",
  bourne: "Shell",
  cli: "Terminal",
  cmd: "CMD",
  console: "Console",
  csh: "csh",
  dash: "Shell",
  dos: "Batch",
  dosbatch: "Batch",
  elvish: "Elvish",
  fish: "Fish",
  ion: "Ion",
  ksh: "ksh",
  mksh: "mksh",
  nu: "Nushell",
  nushell: "Nushell",
  oil: "Oil",
  osh: "OSH",
  pdksh: "pdksh",
  posh: "PowerShell",
  powershell: "PowerShell",
  ps1: "PowerShell",
  pwsh: "PowerShell",
  sh: "Shell",
  "sh-session": "Shell",
  shell: "Shell",
  "shell-script": "Shell",
  "shell-session": "Shell",
  shellscript: "Shell",
  shellsession: "Shell",
  tcsh: "tcsh",
  term: "Terminal",
  terminal: "Terminal",
  winbatch: "Batch",
  xonsh: "Xonsh",
  ysh: "YSH",
  zsh: "Zsh",
  "zsh-session": "Zsh",
};

function displayLanguageLabel(language: string): string {
  const normalized = language.trim().toLowerCase();
  // oxlint-disable-next-line t3code/no-untranslated-copy -- language name
  if (!normalized) return "Shell";
  return (
    FENCE_DISPLAY_NAMES[normalized] ?? normalized.charAt(0).toUpperCase() + normalized.slice(1)
  );
}

const FRAME_LAYOUT = { alignSelf: "stretch", overflow: "hidden" } as const;
const HEADER_LAYOUT = {
  minHeight: 34,
  paddingLeft: 12,
  paddingRight: 8,
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
} as const;
const ACTIONS_LAYOUT = { flexDirection: "row", alignItems: "center", gap: 4 } as const;
const ACTION_BUTTON_LAYOUT = {
  width: 28,
  height: 28,
  alignItems: "center",
  justifyContent: "center",
} as const;
const CODE_BODY_LAYOUT = { padding: 12 } as const;

export function RunnableCodeBlock(props: {
  readonly code: string;
  readonly language: string;
  readonly command: string;
  readonly variant?: MarkdownStyleVariant | undefined;
  readonly onRun: (command: string) => void;
}) {
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const m = useMessages();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sizes = resolveMarkdownFontSizes(
    typography.appearance.baseFontSize,
    typography.appearance.isCodeFontSizeCustom ? typography.appearance.codeFontSize : null,
  );
  const v = theme.variables;
  const bubble = props.variant === "userBubble";
  const surface = flattenThemeColor(
    v[bubble ? "--color-user-bubble" : "--color-screen"],
    v["--color-screen"],
  );
  const on = (color: string) => flattenThemeColor(color, surface);
  const codeText = on(v[bubble ? "--color-md-user-code-text" : "--color-md-code-text"]);
  const codeBackground = on(v[bubble ? "--color-md-user-fence-bg" : "--color-md-code-bg"]);
  const borderColor = bubble ? on(v["--color-user-bubble-foreground"]) : on(v["--color-md-hr"]);
  const mutedInk = colorWithAlpha(codeText, 0.6);
  const dividerColor = colorWithAlpha(codeText, 0.16);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const handleCopy = () => {
    copyText(props.code);
    setCopied(true);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, 1200);
  };

  return (
    <View
      layout={FRAME_LAYOUT}
      style={{
        background: codeBackground,
        borderColor,
        cornerRadius: 8,
      }}
    >
      <View layout={HEADER_LAYOUT}>
        <Text
          fontSize={Math.max(11, Math.round(sizes.codeBlock * 0.85))}
          fontWeight="medium"
          color={mutedInk}
          numberOfLines={1}
        >
          {displayLanguageLabel(props.language)}
        </Text>
        <View layout={ACTIONS_LAYOUT}>
          <Pressable
            accessibilityTitle={m(msg("Run in terminal"))}
            layout={ACTION_BUTTON_LAYOUT}
            onPress={() => props.onRun(props.command)}
          >
            <Icon name="play.fill" size={14} color={mutedInk} />
          </Pressable>
          <Pressable
            accessibilityTitle={copied ? m(msg("Copied")) : m(msg("Copy code"))}
            layout={ACTION_BUTTON_LAYOUT}
            onPress={handleCopy}
          >
            <Icon
              name={copied ? "checkmark" : "doc.on.doc"}
              size={14}
              color={copied ? codeText : mutedInk}
            />
          </Pressable>
        </View>
      </View>
      <View layout={{ height: 0.5, alignSelf: "stretch" }} style={{ background: dividerColor }} />
      <View layout={CODE_BODY_LAYOUT}>
        <Text
          font={typography.monoFont}
          fontSize={sizes.codeBlock}
          lineHeight={sizes.codeBlockLineHeight}
          color={codeText}
          numberOfLines={0}
        >
          {props.code}
        </Text>
      </View>
    </View>
  );
}
