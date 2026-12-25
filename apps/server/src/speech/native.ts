// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-console, t3code/no-global-process-runtime -- native inference subprocess and IPC cleanup run outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { SpeechStreamText } from "@t3tools/contracts/speech";
import {
  findDiskPackageJson,
  isStandaloneExecutable,
  runtimeModuleUrl,
} from "@t3tools/shared/standaloneExecutable";
import { createSpeechAudio } from "./audio.ts";
import { rawAsset } from "../rawAsset.ts";

declare const __T3CODE_BUN_AOT__: boolean | undefined;

type Reply = {
  readonly type: "t3-speech-reply";
  readonly ok: boolean;
  readonly text?: string;
  readonly error?: string;
  readonly supportsStreaming?: boolean;
  readonly supportsLongForm?: boolean;
  readonly supportsTranslation?: boolean;
  readonly supportsVocabulary?: boolean;
  readonly backend?: string;
  readonly languages?: unknown;
  readonly revision?: number;
  readonly preview?: SpeechStreamText | null;
};

type SpeechModule = {
  readonly TranscribeModel: {
    load(
      path: string,
      options: Record<string, unknown>,
    ): Promise<{
      readonly backend: string;
      readonly device?: { readonly deviceType?: string };
      readonly vadInfo: { readonly sampleRate: number; readonly frameSamples: number };
      readonly capabilities: {
        readonly supportsStreaming: boolean;
        readonly supportsTranslate?: boolean;
        readonly maxAudioMs?: number;
        readonly languages?: unknown;
      };
      readonly supports: (feature: string) => boolean;
      readonly accepts?: (family: unknown) => boolean;
      readonly dispose: () => void;
      readonly createVadSession: (options: { readonly nThreads: number }) => {
        readonly dispose: () => void;
        readonly streamReset: () => Promise<void>;
        readonly streamFeed: (
          pcm: Float32Array,
        ) => Promise<{ readonly firstFrame: number; readonly probs: readonly number[] }>;
        readonly streamFlush: () => Promise<{
          readonly firstFrame: number;
          readonly probs: readonly number[];
        }>;
      };
      readonly createSession: (threads: { readonly nThreads: number }) => {
        readonly dispose: () => void;
        readonly run: (
          pcm: Float32Array,
          options: NativeSpeechOptions,
        ) => Promise<{ readonly text: string }>;
        readonly stream: (options: Record<string, unknown>) => Promise<{
          readonly reset: () => void;
          readonly finalize: () => Promise<void>;
          readonly feed: (pcm: Float32Array) => Promise<{
            readonly committedChanged: boolean;
            readonly tentativeChanged: boolean;
          }>;
          readonly text: {
            readonly full: string;
            readonly committed: string;
            readonly tentative: string;
          };
        }>;
      };
    }>;
  };
  readonly getAvailableBackends: () => ReadonlyArray<{
    readonly kind: string;
    readonly deviceType: string;
    readonly deviceId?: string;
    readonly name: string;
    readonly description?: string;
  }>;
  readonly artifactDir: () => string;
};

type SpeechWorkerMessage =
  | {
      readonly kind: "load";
      readonly moduleUrl?: string;
      readonly acceleration: string;
      readonly path: string;
      readonly nThreads: number;
      readonly vadPath?: string;
    }
  | {
      readonly kind: "begin";
      readonly options: NativeSpeechOptions;
      readonly filterSilence: boolean;
      readonly vadPath?: string;
    }
  | { readonly kind: "feed"; readonly pcm: Float32Array }
  | { readonly kind: "finish" }
  | { readonly kind: "reset" }
  | {
      readonly kind: "transcribe";
      readonly pcm: Float32Array;
      readonly options: NativeSpeechOptions;
      readonly filterSilence: boolean;
      readonly vadPath?: string;
    };

async function loadSpeechModule(baseUrl: string, moduleUrl?: string): Promise<SpeechModule> {
  let speech: SpeechModule;
  if (moduleUrl) {
    speech = (await import(moduleUrl)) as SpeechModule;
  } else {
    const packagePath = findDiskPackageJson("transcribe-cpp", baseUrl);
    if (!packagePath) throw new Error("The native speech package is unavailable.");
    speech = NodeModule.createRequire(packagePath)(
      NodePath.join(NodePath.dirname(packagePath), "dist/index.js"),
    ) as SpeechModule;
  }
  if (process.versions.electron && !process.env.TRANSCRIBE_LIBRARY) {
    const directory = speech.artifactDir();
    const unpacked = directory.replace(/\.asar([\\/])/g, ".asar.unpacked$1");
    // Koffi opens native libraries outside Electron's ASAR-aware filesystem.
    if (unpacked !== directory) {
      process.env.TRANSCRIBE_LIBRARY = NodePath.join(
        unpacked,
        process.platform === "win32"
          ? "transcribe.dll"
          : process.platform === "darwin"
            ? "libtranscribe.dylib"
            : "libtranscribe.so",
      );
    }
  }
  return speech;
}

export async function runNativeSpeechWorker(mode: "discover" | "model", moduleUrl?: string) {
  if (!process.send) throw new Error("Speech workers require an IPC channel.");
  const send = process.send.bind(process);
  const baseUrl = runtimeModuleUrl(import.meta.url);
  if (mode === "discover") {
    const { getAvailableBackends } = await loadSpeechModule(baseUrl, moduleUrl);
    send(
      getAvailableBackends()
        .filter((device) => device.deviceType === "gpu" || device.deviceType === "igpu")
        .map((device) => ({
          id: JSON.stringify([device.kind, device.deviceId ?? device.name]),
          name: device.description || device.name,
        })),
    );
    return;
  }

  let speech!: SpeechModule;
  let model!: Awaited<ReturnType<SpeechModule["TranscribeModel"]["load"]>>;
  let threads!: { readonly nThreads: number };
  let vadModel: Awaited<ReturnType<SpeechModule["TranscribeModel"]["load"]>> | undefined;
  let vad: ReturnType<typeof model.createVadSession> | undefined;
  let session: ReturnType<typeof model.createSession> | undefined;
  let offlineSession: ReturnType<typeof model.createSession> | undefined;
  let stream: Awaited<ReturnType<ReturnType<typeof model.createSession>["stream"]>> | undefined;
  let audio: ReturnType<typeof createSpeechAudio> | undefined;
  let options!: NativeSpeechOptions;
  let nativeStreaming = false;
  let lowLatency:
    | { readonly kind: string; readonly chunkMs: number; readonly rightMs: number }
    | undefined;
  let useVad = false;
  let scored = 0;
  let revision = 0;
  let texts: string[] = [];
  let heardAudio = false;

  const warnVad = () =>
    console.warn(
      "Silero silence filtering unavailable; preserving raw recording and using bounded ASR chunks.",
    );
  const resetAsr = () => {
    if (stream) stream.reset();
    if (session) session.dispose();
    if (offlineSession) offlineSession.dispose();
    stream = session = offlineSession = undefined;
  };
  const newAudio = (filterSilence: boolean) =>
    createSpeechAudio({
      frameSamples: 512,
      filterSilence,
      nativeStreaming,
      longForm: model.supports("long_form"),
      maxAudioMs: model.capabilities.maxAudioMs ?? 0,
    });
  const openAsr = async () => {
    if (nativeStreaming) {
      session = model.createSession(threads);
      stream = await session.stream(lowLatency ? { ...options, family: lowLatency } : options);
    }
  };
  const disposeVad = () => {
    vad?.dispose();
    vadModel?.dispose();
    vad = vadModel = undefined;
  };
  const loadVad = async (vadPath: string) => {
    if (vadModel) return;
    vadModel = await speech.TranscribeModel.load(vadPath, { backend: "cpu" });
    if (vadModel.vadInfo.sampleRate !== 16000 || vadModel.vadInfo.frameSamples !== 512) {
      throw new Error("Unsupported Silero model frames.");
    }
    vad = vadModel.createVadSession({ nThreads: 1 });
  };
  const begin = async (
    message: {
      readonly options: NativeSpeechOptions;
      readonly filterSilence: boolean;
      readonly vadPath?: string;
    },
    live: boolean,
  ) => {
    resetAsr();
    options = message.options;
    nativeStreaming = live && model.capabilities.supportsStreaming;
    texts = [];
    scored = revision = 0;
    heardAudio = false;
    useVad =
      Boolean(message.vadPath) &&
      (message.filterSilence || (!nativeStreaming && !model.supports("long_form")));
    if (useVad && message.vadPath) {
      try {
        await loadVad(message.vadPath);
        await vad!.streamReset();
      } catch {
        disposeVad();
        useVad = false;
        warnVad();
      }
    }
    audio = newAudio(useVad && message.filterSilence);
    await openAsr();
  };
  const transcribe = async (pcm: Float32Array): Promise<void> => {
    try {
      // One session serves every chunk of a recording. model.transcribe would open its own with
      // the library's default thread count.
      offlineSession ??= model.createSession(threads);
      texts.push((await offlineSession.run(pcm, options)).text);
    } catch (error) {
      // A session that failed a run is not trusted with the next one.
      offlineSession?.dispose();
      offlineSession = undefined;
      if (
        (error?.constructor?.name !== "OutputTruncated" &&
          error?.constructor?.name !== "InputTooLong") ||
        pcm.length <= 4000
      ) {
        throw error;
      }
      const middle = Math.floor(pcm.length / 2);
      await transcribe(pcm.subarray(0, middle));
      await transcribe(pcm.subarray(middle));
    }
  };
  const decode = async (final: boolean): Promise<SpeechStreamText | null> => {
    let preview: SpeechStreamText | null = null;
    for (const pcm of audio!.take(final)) {
      if (!pcm.length) continue;
      heardAudio = true;
      if (nativeStreaming) {
        const update = await stream!.feed(pcm);
        if (update.committedChanged || update.tentativeChanged) {
          const text = stream!.text;
          preview = { committed: text.committed, tentative: text.tentative };
        }
      } else {
        await transcribe(pcm);
        preview = { committed: texts.join(" ").trim(), tentative: "" };
      }
    }
    return preview;
  };
  const feed = async (pcm: Float32Array | undefined, final = false) => {
    if (pcm) audio!.append(pcm);
    try {
      if (useVad) {
        if (pcm) {
          const result = await vad!.streamFeed(pcm);
          audio!.score(result.firstFrame, result.probs);
          if (result.firstFrame + result.probs.length !== Math.floor(audio!.samples() / 512)) {
            throw new Error("Incomplete Silero frames.");
          }
        }
        if (final) {
          const result = await vad!.streamFlush();
          audio!.score(result.firstFrame, result.probs);
          if (result.firstFrame + result.probs.length !== Math.ceil(audio!.samples() / 512)) {
            throw new Error("Incomplete Silero tail.");
          }
        }
      } else {
        const count = final
          ? Math.ceil(audio!.samples() / 512)
          : Math.floor(audio!.samples() / 512);
        audio!.score(scored, new Array<number>(count - scored).fill(1));
        scored = count;
      }
    } catch {
      // Replay on optional VAD failure, including audio it had withheld; ASR errors stay separate.
      const raw = audio!.audio();
      useVad = false;
      warnVad();
      resetAsr();
      texts = [];
      heardAudio = false;
      audio = newAudio(false);
      audio.append(raw);
      scored = final ? Math.ceil(raw.length / 512) : Math.floor(raw.length / 512);
      audio.score(0, new Array<number>(scored).fill(1));
      await openAsr();
    }
    return await decode(final);
  };

  process.on("message", async (message: SpeechWorkerMessage) => {
    try {
      if (message.kind === "load") {
        speech = await loadSpeechModule(baseUrl, message.moduleUrl);
        const { TranscribeModel, getAvailableBackends } = speech;
        const device = message.acceleration.startsWith("gpu:")
          ? getAvailableBackends().find(
              (item) =>
                (item.deviceType === "gpu" || item.deviceType === "igpu") &&
                JSON.stringify([item.kind, item.deviceId ?? item.name]) ===
                  message.acceleration.slice(4),
            )
          : undefined;
        if (message.acceleration.startsWith("gpu:") && !device) {
          throw new Error("The selected speech GPU is unavailable.");
        }
        model = await TranscribeModel.load(
          message.path,
          device ? { device } : { backend: message.acceleration },
        );
        threads = { nThreads: message.nThreads };
        // A smaller window finalizes sooner but costs several times the compute, which only a
        // dedicated GPU absorbs; CPUs and integrated GPUs keep the model's own window.
        const buffered = { kind: "parakeet_buffered", chunkMs: 560, rightMs: 560 };
        lowLatency =
          model.device?.deviceType === "gpu" &&
          model.capabilities.supportsStreaming &&
          model.accepts?.(buffered)
            ? buffered
            : undefined;
        // Loading Silero with the model keeps the first recording from waiting on it.
        if (message.vadPath) await loadVad(message.vadPath).catch(disposeVad);
        send({
          type: "t3-speech-reply",
          ok: true,
          backend: model.backend,
          languages: model.capabilities.languages,
          supportsStreaming: model.capabilities.supportsStreaming,
          supportsLongForm: model.supports("long_form"),
          supportsTranslation: model.capabilities.supportsTranslate,
          supportsVocabulary: model.supports("vocabulary"),
        });
      } else if (message.kind === "begin") {
        await begin(message, true);
        send({ type: "t3-speech-reply", ok: true });
      } else if (message.kind === "feed") {
        const preview = await feed(message.pcm);
        send({ type: "t3-speech-reply", ok: true, revision: ++revision, preview });
      } else if (message.kind === "finish") {
        await feed(undefined, true);
        if (nativeStreaming && heardAudio) await stream!.finalize();
        const text = nativeStreaming
          ? heardAudio
            ? stream!.text.full
            : ""
          : texts.join(" ").trim();
        resetAsr();
        audio = undefined;
        send({ type: "t3-speech-reply", ok: true, text });
      } else if (message.kind === "reset") {
        resetAsr();
        if (vad) await vad.streamReset();
        audio = undefined;
        send({ type: "t3-speech-reply", ok: true });
      } else if (message.kind === "transcribe") {
        let text: string;
        try {
          await begin(message, false);
          await feed(message.pcm, true);
          text = texts.join(" ").trim();
        } finally {
          // The offline session lives for this batch only; a loaded model can idle for minutes.
          resetAsr();
          audio = undefined;
        }
        send({ type: "t3-speech-reply", ok: true, text });
      }
    } catch (error) {
      send({
        type: "t3-speech-reply",
        ok: false,
        error: error instanceof Error ? (error.stack ?? error.message) : String(error),
      });
    }
  });
  // Exit teardown under in-flight native inference segfaults, so terminate without it.
  process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
}

function speechWorkerArgs(mode: "discover" | "model", moduleUrl?: string) {
  if (
    (typeof __T3CODE_BUN_AOT__ !== "undefined" && __T3CODE_BUN_AOT__) ||
    isStandaloneExecutable()
  ) {
    return ["__speech-worker", mode, ...(moduleUrl ? [moduleUrl] : [])];
  }
  // Normal Node and Electron hosts evaluate the raw script without a sibling artifact.
  const loaderEntry = rawAsset("speech/loadSpeech.raw.mjs");
  const discoveryEntry = rawAsset("speech/discoverSpeech.raw.mjs");
  const entry =
    `const createSpeechAudio = ${createSpeechAudio.toString()};\n` +
    rawAsset("speech/dictation.raw.mjs");
  const loader = `const baseUrl = ${JSON.stringify(runtimeModuleUrl(import.meta.url))};
    const moduleUrl = process.argv[1];${loaderEntry}`;
  return [
    "--input-type=module",
    "-e",
    loader + (mode === "discover" ? discoveryEntry : entry),
    ...(moduleUrl ? [moduleUrl] : []),
  ];
}

// A native library reports its failures on stderr. Read it through a pipe rather than inheriting
// the server's stderr, which would make the server's own writes block, and keep a short tail.
// The tail is the error's cause, never its message: native output stays out of messages.
const STDERR_TAIL_CHARS = 2000;
function keepStderrTail(stderr: NodeJS.ReadableStream | null): () => Error | undefined {
  let tail = "";
  stderr?.setEncoding("utf8");
  stderr?.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-STDERR_TAIL_CHARS);
  });
  return () => {
    const text = tail.trim();
    return text === "" ? undefined : new Error(text);
  };
}

export async function listNativeSpeechGpuDevices(moduleUrl?: string) {
  const child = NodeChildProcess.spawn(process.execPath, speechWorkerArgs("discover", moduleUrl), {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  const stderrTail = keepStderrTail(child.stderr);
  return await new Promise<{ id: string; name: string }[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Speech device discovery timed out."));
    }, 10_000);
    child.on("message", (devices: unknown) => {
      if (
        Array.isArray(devices) &&
        devices.every(
          (device: unknown) =>
            typeof device === "object" &&
            device !== null &&
            "id" in device &&
            typeof device.id === "string" &&
            "name" in device &&
            typeof device.name === "string",
        )
      ) {
        clearTimeout(timer);
        resolve(devices);
        child.kill();
      }
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      child.kill();
      reject(error);
    });
    // "close" follows the last stderr chunk; "exit" can come first and drop the final diagnostics.
    child.once("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`Speech device discovery exited (${code}).`, { cause: stderrTail() }));
    });
  });
}

/** Loads a model in an isolated process. "auto" retries on the CPU when GPU setup fails. */
export async function loadNativeSpeechModel(
  path: string,
  signal: AbortSignal,
  moduleUrl?: string,
  acceleration = "auto",
  vadPath?: string,
) {
  try {
    return await loadNativeSpeechModelOnce(path, signal, moduleUrl, acceleration, vadPath);
  } catch (error) {
    if (acceleration !== "auto" || signal.aborted) throw error;
    return await loadNativeSpeechModelOnce(path, signal, moduleUrl, "cpu", vadPath);
  }
}

async function loadNativeSpeechModelOnce(
  path: string,
  signal: AbortSignal,
  moduleUrl?: string,
  acceleration = "auto",
  vadPath?: string,
) {
  signal.throwIfAborted();
  const child = NodeChildProcess.spawn(process.execPath, speechWorkerArgs("model"), {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    serialization: "advanced",
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      // Backend registration can initialize drivers even when model placement is CPU.
      ...(acceleration === "cpu" ? { TRANSCRIBE_BACKENDS: "cpu" } : {}),
    },
  });
  let stopped = false;
  let pending: ReturnType<typeof Promise.withResolvers<Reply>> | undefined;
  const exited = Promise.withResolvers<void>();
  const fail = (error: Error) => {
    stopped = true;
    pending?.reject(error);
    pending = undefined;
  };
  child.on("error", (error) => {
    fail(error);
    exited.resolve();
  });
  const stderrTail = keepStderrTail(child.stderr);
  // "close" follows the last stderr chunk; "exit" can come first and drop the final diagnostics.
  child.on("close", (code, exitSignal) => {
    fail(new Error(`Speech process exited (${exitSignal ?? code}).`, { cause: stderrTail() }));
    signal.removeEventListener("abort", stop);
    exited.resolve();
  });
  child.on("message", (message: unknown) => {
    if (
      typeof message !== "object" ||
      message === null ||
      !("type" in message) ||
      message.type !== "t3-speech-reply"
    )
      return;
    const reply = message as Reply;
    const request = pending;
    pending = undefined;
    if (reply.ok) request?.resolve(reply);
    else request?.reject(new Error(reply.error ?? "Native speech failed."));
  });
  function stop() {
    fail(new Error("Speech process stopped."));
    // Never call native dispose while inference is active. The OS owns cleanup of the isolated process.
    child.kill("SIGKILL");
  }
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const send = (message: object) => {
    if (stopped) return Promise.reject(new Error("Speech process stopped."));
    if (pending) return Promise.reject(new Error("Speech process is busy."));
    const request = Promise.withResolvers<Reply>();
    pending = request;
    child.send(message, (error) => {
      if (error) {
        request.reject(error);
        if (pending === request) pending = undefined;
      }
    });
    return request.promise;
  };
  const dispose = async () => {
    stop();
    await exited.promise;
  };
  const cores = NodeOS.availableParallelism();
  let loaded: Reply;
  try {
    loaded = await send({
      kind: "load",
      path,
      moduleUrl,
      acceleration,
      vadPath,
      // The library default is a thread per core, and those threads spin while they wait on
      // each other, so a decode on a machine busy with agents slows down several times over.
      // Half the cores avoids most of that at a modest cost when the machine is idle.
      nThreads: Math.min(cores, Math.max(2, Math.floor(cores / 2))),
    });
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    backend: loaded.backend ?? "unknown",
    languages: Array.isArray(loaded.languages)
      ? loaded.languages.filter((entry): entry is string => typeof entry === "string")
      : [],
    supportsStreaming: loaded.supportsStreaming === true,
    supportsLongForm: loaded.supportsLongForm === true,
    supportsTranslation: loaded.supportsTranslation === true,
    supportsVocabulary: loaded.supportsVocabulary === true,
    begin: async (options: NativeSpeechOptions, filterSilence: boolean, vadPath?: string) => {
      await send({ kind: "begin", options, filterSilence, vadPath });
    },
    feed: async (pcm: Float32Array) => {
      const reply = await send({ kind: "feed", pcm });
      if (typeof reply.revision !== "number" || reply.preview === undefined)
        throw new Error("Invalid speech stream response.");
      return { revision: reply.revision, text: reply.preview };
    },
    finish: async () => {
      const reply = await send({ kind: "finish" });
      if (typeof reply.text !== "string") throw new Error("Invalid speech stream response.");
      return reply.text;
    },
    reset: async () => {
      const inFlight = pending?.promise;
      if (inFlight) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            inFlight.catch(() => undefined),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error("Speech stream reset timed out.")),
                1_000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
      }
      await send({ kind: "reset" });
    },
    transcribe: async (
      pcm: Float32Array,
      options: NativeSpeechOptions,
      filterSilence: boolean,
      vadPath?: string,
    ) => {
      const result = await send({ kind: "transcribe", pcm, options, filterSilence, vadPath });
      if (typeof result.text !== "string") throw new Error("Invalid speech process response.");
      return { text: result.text };
    },
    dispose,
  };
}

type NativeSpeechOptions = {
  readonly timestamps: "none";
  readonly task?: "translate";
  readonly targetLanguage?: "en";
  readonly language?: string;
  readonly vocabulary?: readonly string[];
};
