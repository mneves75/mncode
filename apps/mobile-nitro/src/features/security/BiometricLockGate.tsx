import { useAtomValue } from "@effect/atom-react";
import { shouldRequireBiometricUnlock } from "@t3tools/client-runtime/state/biometric-lock";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { Platform } from "nitro-ui-core";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";

export function BiometricLockGate() {
  const m = useMessages();
  const theme = useTheme();
  const preferences = useAtomValue(preferencesAtom);
  const enabled = Platform.OS === "ios" && preferences.biometricAppLockEnabled;
  const graceSeconds = preferences.biometricLockGraceSeconds;

  const backgroundedUptimeRef = useRef<number | null>(null);
  const hasUnlockedRef = useRef(false);
  const [locked, setLocked] = useState(() =>
    shouldRequireBiometricUnlock({
      enabled,
      graceSeconds,
      backgroundedUptimeMs: null,
      currentUptimeMs: t3Platform().monotonicUptimeMs(),
      hasUnlockedThisSession: false,
    }),
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    return onAppStateChange((state) => {
      const nowMs = t3Platform().monotonicUptimeMs();
      if (state === "background") {
        backgroundedUptimeRef.current = nowMs;
        return;
      }
      if (state === "active") {
        const needsLock = shouldRequireBiometricUnlock({
          enabled,
          graceSeconds,
          backgroundedUptimeMs: backgroundedUptimeRef.current,
          currentUptimeMs: nowMs,
          hasUnlockedThisSession: hasUnlockedRef.current,
        });
        if (needsLock) {
          hasUnlockedRef.current = false;
          setLocked(true);
        }
      }
    });
  }, [enabled, graceSeconds]);

  if (!enabled || !locked) return null;

  const handleUnlock = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await t3Platform().authenticateBiometrics(m(msg("Unlock mncode")));
      if (ok) {
        hasUnlockedRef.current = true;
        backgroundedUptimeRef.current = null;
        setLocked(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      layout={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        paddingLeft: 32,
        paddingRight: 32,
      }}
      style={{ background: theme.screen }}
    >
      <Icon name="lock.fill" size={36} color={theme.foreground} />
      <Text fontSize={20} fontWeight="bold" color={theme.foreground}>
        {m(msg("mncode is locked"))}
      </Text>
      <Button
        tone="primary"
        label={m(msg("Unlock"))}
        disabled={busy}
        onPress={() => void handleUnlock()}
      />
    </View>
  );
}
