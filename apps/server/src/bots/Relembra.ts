// oxlint-disable effecttsgo/node-builtin-import -- execFile limits both pipes and accepts an isolated environment and AbortSignal.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export type RelembraRequest =
  | { action: "find"; query: string }
  | { action: "note"; text: string }
  | { action: "supersede"; id: string; text: string }
  | { action: "handoff_resume" }
  | { action: "handoff_save"; text: string; rev?: string | undefined }
  | { action: "handoff_take" | "handoff_done"; rev: string };

interface Binding {
  readonly binary: string;
  readonly stateDir: string;
  readonly botId: string;
  readonly projectId: string;
}

export class RelembraError extends Schema.TaggedError<RelembraError>()("RelembraError", {
  reason: Schema.Literals(["unavailable", "invalid", "unsupported", "conflict", "rejected"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unsupported":
        return "Relembra must support host-bound handoffs without Git.";
      case "conflict":
        return "Relembra revision changed. Resume and review before retrying.";
      case "invalid":
        return "Invalid Relembra request or scope.";
      case "rejected":
        return "Relembra rejected this operation.";
      case "unavailable":
        return "Relembra is unavailable. Check its binary and private store.";
    }
  }
}

const isId = Schema.is(Schema.String.check(Schema.isUUID()));
const encodeIdentity = Schema.encodeSync(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String])),
);
const decodeResponse = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ ok: Schema.Literal(true), data: Schema.Unknown }),
      Schema.Struct({ ok: Schema.Literal(false), error: Schema.Struct({ code: Schema.String }) }),
    ]),
  ),
);
const isRelembraError = Schema.is(RelembraError);

function command(request: RelembraRequest): string[] {
  switch (request.action) {
    case "find":
      if (
        !request.query.trim() ||
        request.query.trimStart().startsWith("-") ||
        Buffer.byteLength(request.query) > 1024
      )
        break;
      return ["find", request.query, "--limit", "10"];
    case "note":
      return ["note", "--trust", "untrusted"];
    case "supersede":
      if (!isId(request.id)) break;
      return ["supersede", request.id, "--trust", "untrusted"];
    case "handoff_resume":
      return ["handoff", "resume"];
    case "handoff_save":
      if (request.rev === undefined) return ["handoff", "save"];
      if (!isId(request.rev)) break;
      return ["handoff", "save", "--rev", request.rev];
    case "handoff_take":
    case "handoff_done":
      if (!isId(request.rev)) break;
      return ["handoff", request.action === "handoff_take" ? "take" : "done", "--rev", request.rev];
  }
  throw new RelembraError({ reason: "invalid" });
}

async function privateDirectory(path: string, isWindows: boolean) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await NodeFSP.lstat(path);
  if (!stat.isDirectory() || (!isWindows && (stat.mode & 0o077) !== 0)) {
    throw new RelembraError({ reason: "unavailable" });
  }
}

export const run = Effect.fn("Relembra.run")(function* (input: Binding, request: RelembraRequest) {
  const isWindows = yield* HostProcess.isWindows;
  return yield* Effect.tryPromise({
    try: async (signal) => {
      if (!NodePath.isAbsolute(input.binary) || !NodePath.isAbsolute(input.stateDir)) {
        throw new RelembraError({ reason: "unavailable" });
      }
      if (!input.botId.trim() || !input.projectId.trim()) {
        throw new RelembraError({ reason: "invalid" });
      }
      const args = command(request);
      const stdin = "text" in request ? request.text : "";
      if (
        Buffer.byteLength(stdin) > (request.action === "handoff_save" ? 8192 : 280) ||
        stdin.includes("\0")
      ) {
        throw new RelembraError({ reason: "invalid" });
      }
      const digest = NodeCrypto.createHash("sha256")
        .update(encodeIdentity([input.botId, input.projectId]))
        .digest("hex");
      const root = NodePath.join(input.stateDir, "relembra");
      const home = NodePath.join(root, digest);
      await privateDirectory(root, isWindows);
      await privateDirectory(home, isWindows);
      const env = {
        HOME: home,
        RELEMBRA_HOME: home,
        RELEMBRA_SCOPE: `bot-${digest.slice(32)}`,
        RELEMBRA_GLOBAL_SCOPE: "",
        RELEMBRA_HANDOFF_KEY: `bot_${digest.slice(0, 32)}`,
      };
      function invoke(argv: string[], text = "") {
        return new Promise<{ success: boolean; output: string }>((resolve, reject) => {
          const child = NodeChildProcess.execFile(
            input.binary,
            argv,
            {
              signal,
              env,
              cwd: home,
              windowsHide: true,
              encoding: "utf8",
              timeout: 5000,
              killSignal: "SIGKILL",
              maxBuffer: 64 * 1024,
            },
            (error, stdout) => {
              if (error && typeof error.code !== "number") reject(error);
              else resolve({ success: !error, output: stdout.trim() });
            },
          );
          child.stdin?.on("error", (err: NodeJS.ErrnoException) => {
            if (err.code !== "EPIPE") reject(err);
          });
          // Even an empty write can raise EPIPE on Linux if a read-only command already exited.
          child.stdin?.end(text || undefined);
        });
      }

      if (args[0] === "handoff") {
        // Older binaries silently ignore the binding and could update a parent checkout instead.
        const help = await invoke(["handoff", "--help"]);
        if (!help.success || !help.output.includes("RELEMBRA_HANDOFF_KEY"))
          throw new RelembraError({ reason: "unsupported" });
      } else {
        // A fresh private store cannot be searched until initialized. This creates no entries.
        const init = await invoke(["init", "--json"]);
        if (!init.success || !decodeResponse(init.output).ok)
          throw new RelembraError({ reason: "unavailable" });
      }
      const result = await invoke([...args, "--json"], stdin);
      const response = decodeResponse(result.output);
      if (result.success && response.ok) return result.output;
      if (!result.success && !response.ok) {
        if (request.action === "handoff_resume" && response.error.code === "not-found")
          return '{"ok":true,"data":null}';
        throw new RelembraError({
          reason: response.error.code === "op-conflict" ? "conflict" : "rejected",
        });
      }
      throw new RelembraError({ reason: "unavailable" });
    },
    catch: (cause) =>
      isRelembraError(cause) ? cause : new RelembraError({ reason: "unavailable", cause }),
  });
});
