// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Wraps Bun.Terminal callbacks outside Effect fibers.
import * as NodeOS from "node:os";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as PtyAdapter from "@t3tools/shared/PtyAdapter";

export interface BunTerminalInstance {
  readonly closed?: boolean;
  write(data: string | Uint8Array): number;
  resize(cols: number, rows: number): void;
  close(): void;
}

export interface BunSpawnedPtyProcess {
  readonly pid: number;
  readonly exited: Promise<number>;
  readonly signalCode: string | null;
  kill(signal?: string | number): void;
}

export interface BunTerminalRuntime {
  readonly Terminal: new (options: {
    cols: number;
    rows: number;
    name?: string;
    data: (terminal: BunTerminalInstance, data: Uint8Array) => void;
    exit?: (terminal: BunTerminalInstance, exitCode: number, signal: string | null) => void;
  }) => BunTerminalInstance;
  spawn(
    cmd: ReadonlyArray<string>,
    options: {
      cwd: string;
      env: Record<string, string>;
      terminal: BunTerminalInstance;
    },
  ): BunSpawnedPtyProcess;
}

function getBunRuntime(): BunTerminalRuntime | undefined {
  const bun = (globalThis as { readonly Bun?: Partial<BunTerminalRuntime> }).Bun;
  if (!bun || typeof bun.Terminal !== "function" || typeof bun.spawn !== "function") {
    return undefined;
  }
  return bun as BunTerminalRuntime;
}

function resolveSignalNumber(signalCode: string | null): number | null {
  if (!signalCode) return null;
  const signals = NodeOS.constants.signals as Readonly<Record<string, number>>;
  return typeof signals[signalCode] === "number" ? signals[signalCode] : null;
}

function normalizeSpawnEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) normalized[key] = value;
  }
  if (normalized["TERM"] === undefined) {
    normalized["TERM"] = "xterm-256color";
  }
  return normalized;
}

class BunPtyProcess implements PtyAdapter.PtyProcess {
  readonly pid: number;
  private readonly terminal: BunTerminalInstance;
  private readonly process: BunSpawnedPtyProcess;
  private readonly decoder = new TextDecoder("utf-8", { fatal: false });
  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<(event: PtyAdapter.PtyExitEvent) => void>();
  private readonly bufferedChunks: Array<string> = [];
  private exitEvent: PtyAdapter.PtyExitEvent | undefined;
  private finalized = false;

  constructor(input: {
    readonly runtime: BunTerminalRuntime;
    readonly command: ReadonlyArray<string>;
    readonly cwd: string;
    readonly cols: number;
    readonly rows: number;
    readonly env: NodeJS.ProcessEnv;
  }) {
    this.terminal = new input.runtime.Terminal({
      cols: input.cols,
      rows: input.rows,
      name: "xterm-256color",
      data: (_terminal, bytes) => {
        const text = this.decoder.decode(bytes, { stream: true });
        if (text.length > 0) this.emitData(text);
      },
      exit: () => {
        // Defer final exit event to process.exited so exitCode matches the child's status.
      },
    });

    try {
      this.process = input.runtime.spawn(input.command, {
        cwd: input.cwd,
        env: normalizeSpawnEnv(input.env),
        terminal: this.terminal,
      });
    } catch (error) {
      this.closeTerminal();
      throw error;
    }

    this.pid = this.process.pid;
    void this.process.exited
      .then((exitCode) => {
        // Yield briefly so the event loop drains any trailing bytes from the PTY master fd.
        setTimeout(() => {
          this.finalizeExit({
            exitCode,
            signal: resolveSignalNumber(this.process.signalCode),
          });
        }, 10);
      })
      .catch(() => {
        this.finalizeExit({ exitCode: 1, signal: null });
      });
  }

  private emitData(text: string): void {
    if (this.dataListeners.size === 0) {
      this.bufferedChunks.push(text);
      return;
    }
    for (const listener of this.dataListeners) listener(text);
  }

  private closeTerminal(): void {
    try {
      if (!this.terminal.closed) this.terminal.close();
    } catch {
      // Ignore double-close or already-closed PTY master errors during teardown.
    }
  }

  private finalizeExit(event: PtyAdapter.PtyExitEvent): void {
    if (this.finalized) return;
    this.finalized = true;
    const remainder = this.decoder.decode();
    if (remainder.length > 0) this.emitData(remainder);
    this.closeTerminal();
    this.exitEvent = event;
    this.dataListeners.clear();
    for (const listener of this.exitListeners) listener(event);
    this.exitListeners.clear();
  }

  write(data: string | Buffer): void {
    if (this.finalized || this.terminal.closed) return;
    this.terminal.write(data);
  }

  resize(cols: number, rows: number): void {
    if (this.finalized || this.terminal.closed) return;
    this.terminal.resize(cols, rows);
  }

  kill(signal?: string): void {
    if (this.finalized) return;
    try {
      this.process.kill(signal);
    } catch {
      // Child may already have exited before kill arrived.
    }
  }

  onData(callback: (data: string) => void): () => void {
    if (this.finalized) return () => {};
    this.dataListeners.add(callback);
    if (this.bufferedChunks.length > 0) {
      for (const chunk of this.bufferedChunks.splice(0)) {
        callback(chunk);
      }
    }
    return () => {
      this.dataListeners.delete(callback);
    };
  }

  onExit(callback: (event: PtyAdapter.PtyExitEvent) => void): () => void {
    if (this.exitEvent) {
      callback(this.exitEvent);
      return () => {};
    }
    this.exitListeners.add(callback);
    return () => {
      this.exitListeners.delete(callback);
    };
  }
}

export function makeBunPtyAdapterLayer(runtimeProvider: () => BunTerminalRuntime | undefined) {
  return Layer.sync(PtyAdapter.PtyAdapter, () =>
    PtyAdapter.PtyAdapter.of({
      spawn: Effect.fn("BunPtyAdapter.spawn")(function* (input) {
        const runtime = runtimeProvider();
        if (!runtime) {
          return yield* new PtyAdapter.PtySpawnError({
            adapter: "bun-terminal",
            shell: input.shell,
            cause: new Error("Bun.Terminal runtime is unavailable."),
          });
        }
        return yield* Effect.try({
          try: () =>
            new BunPtyProcess({
              runtime,
              command: [input.shell, ...(input.args ?? [])],
              cwd: input.cwd,
              cols: input.cols,
              rows: input.rows,
              env: input.env,
            }),
          catch: (cause) =>
            new PtyAdapter.PtySpawnError({
              adapter: "bun-terminal",
              shell: input.shell,
              cause,
            }),
        });
      }),
    }),
  );
}

export const layer = makeBunPtyAdapterLayer(getBunRuntime);
