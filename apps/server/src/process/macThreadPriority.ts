import * as HostProcess from "@t3tools/shared/HostProcess";
import { createDiskRequire } from "@t3tools/shared/standaloneExecutable";
import * as Effect from "effect/Effect";

// sys/qos.h
const QOS_CLASS_USER_INITIATED = 0x19;

const requireForKoffi = createDiskRequire(import.meta.url);

const resolveKoffi = (): string | undefined => {
  try {
    return requireForKoffi.resolve("koffi");
  } catch {
    return undefined;
  }
};

/** Path of the `koffi` module that raises threads on macOS; undefined elsewhere or if missing. */
export const threadPriorityModule = Effect.map(HostProcess.Platform, (platform) =>
  platform === "darwin" ? resolveKoffi() : undefined,
);

const raiseThread = (modulePath: string): boolean => {
  try {
    const koffi = requireForKoffi(modulePath) as typeof import("koffi");
    const setQosClass = koffi
      .load("/usr/lib/libSystem.B.dylib")
      .func("int pthread_set_qos_class_self_np(uint32_t, int)");
    return setQosClass(QOS_CLASS_USER_INITIATED, 0) === 0;
  } catch {
    return false;
  }
};

/**
 * Keeps the event loop responsive while agents, builds and tests fill every core. Linux does this
 * with cgroup weights (AgentScope); macOS has none and barely separates `nice` levels. Processes a
 * raised thread starts keep the ordinary priority.
 */
export const raiseMainThread = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return;
  const modulePath = yield* threadPriorityModule;
  if (modulePath !== undefined && raiseThread(modulePath)) return;
  yield* Effect.logWarning(
    "Could not raise the server's thread priority; a busy Mac can make mncode slow to respond",
  );
});
