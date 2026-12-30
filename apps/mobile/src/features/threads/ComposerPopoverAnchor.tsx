import type { ReactNode } from "react";
import { useEffect } from "react";
import Animated, { FadeInDown, ReduceMotion } from "react-native-reanimated";

import { MOBILE_MOTION } from "../../lib/designTokens";

import { useComposerPopoverHost } from "./ComposerPopoverHost";

const enterFromComposer = FadeInDown.duration(MOBILE_MOTION.adjust)
  .withInitialValues({ transform: [{ translateY: 4 }] })
  .reduceMotion(ReduceMotion.System);

export function ComposerPopoverAnchor(props: {
  readonly children: ReactNode;
  /** For content that is not interactive: touches around and on it reach what is underneath. */
  readonly passthrough?: boolean;
}) {
  const popoverHeight = useComposerPopoverHost()?.popoverHeight;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets the popover host's shared height value when the anchor unmounts
  useEffect(
    () => () => {
      popoverHeight?.set(0);
    },
    [popoverHeight],
  );
  return (
    <Animated.View
      entering={props.passthrough ? undefined : enterFromComposer}
      pointerEvents={props.passthrough ? "none" : undefined}
      className="absolute inset-x-0 bottom-full z-10 mb-2"
      onLayout={(event) => {
        popoverHeight?.set(event.nativeEvent.layout.height);
      }}
    >
      {props.children}
    </Animated.View>
  );
}
