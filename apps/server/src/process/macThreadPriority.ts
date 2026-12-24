import * as HostProcess from "@t3tools/shared/HostProcess";
import { createDiskRequire } from "@t3tools/shared/standaloneExecutable";
import * as Effect from "effect/Effect";

// pthread.h
const SCHED_OTHER = 1;
// Ordinary programs run at 31 and the focused app's windows at 46 or more.
const PRIORITY = 37;

const requireForKoffi = createDiskRequire(import.meta.url);

/**
 * Path of the `koffi` module that raised the server's main thread, for its database workers to use.
 * Undefined on other platforms and in CLI commands, which keep the ordinary priority.
 */
export const raised: { koffiPath?: string } = {};

const raiseThread = () => {
  try {
    const koffiPath = requireForKoffi.resolve("koffi");
    const koffi = requireForKoffi(koffiPath) as typeof import("koffi");
    const system = koffi.load("/usr/lib/libSystem.B.dylib");
    const self = system.func("void *pthread_self()")();
    const setPriority = system.func("int pthread_setschedparam(void *, int, void *)");
    const param = Buffer.alloc(8);
    param.writeInt32LE(PRIORITY);
    // Not a QoS class: under a desktop app macOS accepts one and leaves the priority unchanged.
    if (setPriority(self, SCHED_OTHER, param) === 0) raised.koffiPath = koffiPath;
  } catch {}
};

/**
 * Keeps the event loop responsive while agents, builds and tests fill every core. Linux does this
 * with cgroup weights (AgentScope); macOS has none and barely separates `nice` levels. Processes a
 * raised thread starts keep the ordinary priority.
 */
export const raiseMainThread = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return;
  raiseThread();
  if (raised.koffiPath !== undefined) return;
  yield* Effect.logWarning(
    "Could not raise the server's thread priority; a busy Mac can make mncode slow to respond",
  );
});
