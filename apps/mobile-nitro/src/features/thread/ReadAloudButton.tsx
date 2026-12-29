import {
  getSpeechSynthesisModels,
  startSpeechSynthesis,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  SPEECH_SYNTHESIS_MAX_TEXT,
  type SpeechSynthesisProvider,
} from "@t3tools/contracts/readAloud";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { memo, useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useAppForeground } from "../../lib/screenState.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { runSpeech } from "../../state/voice.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { type AudioPlayerStatus, createAudioPlayer } from "../../ui/AudioPlayer.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";

const SYNTHESIS_PROVIDERS: ReadonlyArray<SpeechSynthesisProvider> = [
  "local",
  "xai",
  "elevenlabs",
  "openrouter",
];

const BUTTON_LAYOUT = {
  width: 30,
  height: 30,
  alignItems: "center" as const,
  justifyContent: "center" as const,
} as const;

type Player = ReturnType<typeof createAudioPlayer>;

function releasePlayer(ref: { current: Player | null }) {
  const player = ref.current;
  ref.current = null;
  if (player === null) return;
  player.setOnStatus(undefined);
  player.pause();
  player.release();
}

export const ReadAloudButton = memo(function ReadAloudButton(props: {
  readonly environmentId: EnvironmentId;
  readonly text: string;
}) {
  const theme = useTheme();
  const m = useMessages();
  const foreground = useAppForeground();
  const playerRef = useRef<Player | null>(null);
  const generation = useRef(0);
  const [status, setStatus] = useState<AudioPlayerStatus | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(
    () => () => {
      generation.current += 1;
      releasePlayer(playerRef);
    },
    [],
  );

  useEffect(() => {
    if (foreground) return;
    generation.current += 1;
    playerRef.current?.pause();
  }, [foreground]);
  if (!foreground && loading) setLoading(false);

  const playing = status?.playing === true;

  const stop = () => {
    generation.current += 1;
    setLoading(false);
    releasePlayer(playerRef);
    setStatus(null);
  };

  const play = async () => {
    const trimmed = props.text.trim();
    if (trimmed.length === 0) return;
    const request = ++generation.current;
    setLoading(true);
    releasePlayer(playerRef);
    setStatus(null);
    const prepared = Option.getOrNull(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(props.environmentId)),
    );
    if (!prepared) {
      setLoading(false);
      void showAlert(
        m(msg("Read aloud unavailable")),
        m(msg("Connect to this server to synthesize speech.")),
      );
      return;
    }
    let started: { readonly url: string } | null = null;
    for (const provider of SYNTHESIS_PROVIDERS) {
      const catalog = await runSpeech(getSpeechSynthesisModels(prepared, provider)).catch(
        () => null,
      );
      if (generation.current !== request) return;
      if (!catalog || catalog.error || catalog.defaultModel.length === 0) continue;
      const result = await runSpeech(
        startSpeechSynthesis(prepared, provider, {
          text: trimmed.slice(0, SPEECH_SYNTHESIS_MAX_TEXT),
          model: catalog.defaultModel,
          voice: "",
          speed: 1,
          language: "auto",
        }),
      ).catch(() => null);
      if (generation.current !== request) return;
      if (result) {
        started = result;
        break;
      }
    }
    if (!started) {
      setLoading(false);
      void showAlert(
        m(msg("Read aloud unavailable")),
        m(msg("No speech synthesis provider is configured on this server.")),
      );
      return;
    }
    const player = createAudioPlayer();
    playerRef.current = player;
    player.setOnStatus((next) => {
      if (playerRef.current !== player) return;
      if (next.isLoaded || next.error) setLoading(false);
      if (next.isLoaded && !next.playing && !next.didJustFinish && !next.error) {
        player.play();
      }
      if (next.didJustFinish || next.error) {
        releasePlayer(playerRef);
        setStatus(null);
        return;
      }
      setStatus(next);
    });
    player.load(started.url);
  };

  return (
    <Pressable
      onPress={() => {
        if (playing || loading) {
          stop();
        } else {
          void play();
        }
      }}
      accessibilityTitle={
        playing || loading ? m(msg("Stop reading aloud")) : m(msg("Read message aloud"))
      }
      layout={BUTTON_LAYOUT}
    >
      {loading && !playing ? (
        <ActivityIndicator layout={{ width: 13, height: 13 }} />
      ) : (
        <Icon
          name={playing ? "stop.fill" : "speaker.wave.2"}
          size={13}
          color={playing ? theme.danger : theme.iconSubtle}
        />
      )}
    </Pressable>
  );
});
