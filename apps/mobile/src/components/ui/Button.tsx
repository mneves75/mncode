import type { ReactNode } from "react";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { Pressable, View } from "react-native";
import { useReduceMotionEnabled } from "../../lib/appState";
import { useDelayedStatus } from "../../lib/useDelayedStatus";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText } from "./AppText";
import { cn } from "../../lib/cn";

export interface ButtonProps {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  /** A mark that is not a system symbol, such as a provider's logo; shown in place of `icon`. */
  readonly leading?: ReactNode;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly accessibilityHint?: string;
  readonly loading?: boolean;
  readonly tone?: "primary" | "secondary" | "danger" | "text" | "contrast";
  readonly fullWidth?: boolean;
  readonly size?: "default" | "compact";
}

const TONE_CLASS_NAMES = {
  contrast: ["bg-foreground", "text-screen"],
  primary: ["bg-primary", "text-primary-foreground"],
  secondary: ["bg-secondary", "text-secondary-foreground"],
  danger: ["bg-danger", "text-danger-foreground"],
  text: ["bg-transparent", "text-primary-text"],
} as const;

export function Button(props: ButtonProps) {
  const [containerClassName, labelClassName] = TONE_CLASS_NAMES[props.tone ?? "secondary"];
  const disabled = Boolean(props.disabled || props.loading);
  const reducedMotion = useReduceMotionEnabled();
  const showSpinner = useDelayedStatus(
    props.loading ? "busy" : "idle",
    props.loading ? true : null,
    180,
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled, busy: Boolean(props.loading) }}
      disabled={disabled}
      onPress={props.onPress}
      className={cn(
        "items-center justify-center rounded-full active:opacity-70",
        props.size === "compact" ? "min-h-10 px-5" : "min-h-[44px] px-6 android:min-h-[48px]",
        props.fullWidth ? "w-full" : "self-start",
        disabled ? "bg-subtle-strong" : containerClassName,
        props.disabled && "opacity-50",
      )}
    >
      {({ pressed }) => (
        <>
          <View
            pointerEvents="none"
            className="max-w-full flex-row items-center justify-center gap-2"
            style={{
              opacity: showSpinner ? 0 : 1,
              transform: pressed && !reducedMotion ? [{ scale: 0.975 }] : undefined,
            }}
          >
            {props.leading ? (
              props.leading
            ) : props.icon ? (
              <SymbolView
                name={props.icon}
                size={18}
                tintColorClassName={
                  disabled ? "accent-foreground-muted" : labelClassName.replace("text-", "accent-")
                }
              />
            ) : null}
            <AppText
              className={cn(
                "min-w-0 shrink text-center font-t3-medium",
                disabled ? "text-foreground-muted" : labelClassName,
              )}
            >
              {props.label}
            </AppText>
          </View>
          {showSpinner ? (
            <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
              <AppActivityIndicator colorClassName="accent-foreground-muted" />
            </View>
          ) : null}
        </>
      )}
    </Pressable>
  );
}
