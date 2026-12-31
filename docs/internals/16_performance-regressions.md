# Performance regression checks

Compare matched workloads with `ab <checkoutA> <checkoutB>` on one machine.
Use each runner's `--help` for cases.

- [Server](../../scripts/metrics/server) — `vp run report:server run --only rest,quiet,working`
  measures fixed cost, thread scaling and editing throughput. Requires the real Claude CLI.
  Use `--no-agent-scope` **only on Linux** to match macOS and Windows.
- [Web](../../scripts/metrics/web) — install with `node scripts/node_modules/playwright-core/cli.js install --only-shell chromium`.
  For `vp run report:client`, inspect later long tasks in `--trace` for shortcut latency.
  Compare `--renders` runs separately. Use at least two independent runs per side.

## Wire and payload budgets

Payload budgets are enforced in
[`transferBudgetV2.integration.test.ts`](../../apps/server/benchmarks/transferBudgetV2.integration.test.ts)
(whose opt-in objects are typed `Required` against contracts so new client opt-ins must be tested)
and reported on PRs by `TransferBudgetReport.integration.ts`. Broad bidirectional (RX + TX) wire
transfer across real HTTP, SSE, and WebSocket handlers (in both `remote` compressed and
`uncompressed` modes) is enforced in
[`wireTransferBenchmark.integration.test.ts`](../../apps/server/benchmarks/wireTransferBenchmark.integration.test.ts),
and client-side subscription, prefetch, Ack, and refetch efficiency is enforced in
[`wireEfficiency.test.ts`](../../packages/client-runtime/benchmarks/wireEfficiency.test.ts). Run
`vp run report:wire run --out <path>` and `vp run report:wire compare <before> <after>` locally
whenever changing wire schemas, RPC streaming, compression, config/settings/shell sync, or client
query/subscription wiring; CI publishes all three measurements in the single PR comment managed by
[`thread-transfer-report.yml`](../../.github/workflows/thread-transfer-report.yml).

Core wire invariants:

- **Bounded windows.** Cold opens, history pages, and resume catch-ups enforce byte and row bounds
  before decoding full payloads, and exclude finished runs and duplicate message tables outside the
  active window.
- **Skipped rows are a gap, not a load.** Reaching an old entry by loading every row after it costs
  seconds on a long thread, so a client that sends `detach` gets the page around the entry and
  records the rows it skipped as a gap
  ([`threadHistoryMerge.ts`](../../packages/client-runtime/src/state/threadHistoryMerge.ts)). A
  cold open whose newest turn is longer than the window does the same for a client that accepts
  `historyGapCursor`: it gets the turn's prompt, a gap, and the turn's latest rows. Only a timeline
  that draws gaps may ask: the web chat view and the mobile thread feed do (`TimelineHistoryGaps`).
  Pages beside a gap are placed by turn-item ordinal, so the server never detaches a thread that
  shows a fork's ancestry. Rows below a jump's gap can start mid-run, with their prompt unloaded.
- **No raw tool bodies on thread snapshots.** Raw command output, dynamic-tool result bodies, and
  inline file-change bodies are omitted at the wire boundary (diffs and explicit transcript exports
  fetch full data on demand).
- **Live command output bypasses orchestration events.** Adapters stream raw command output to
  [`CommandOutputHub`](../../apps/server/src/orchestration-v2/CommandOutputHub.ts) ahead of event
  ingestion, and clients subscribe only while a command row is expanded. Never route output deltas
  through `turn_item.updated`—a busy command would flood the event store and stall every thread.
- **Incremental shell sync.** Initial shells send active navigation rows only (omitting archived
  rows, idle subagents, and older settled threads), and resumes send deltas rather than full
  snapshots.

## Server process metrics

`report:server` measures server CPU, wakeups, RSS, heap, and first-request latency against a fake
Anthropic API and the real `claude` CLI:

- Use `scaling` to separate per-thread cost from fixed server overhead, and `--soak <minutes>` to
  spot rising heap slopes (leaks). A leak only shows in code the soak drives, so give a new
  subsystem with long-lived state a part in its workload.
- Steer server work by `working`: many worktree threads editing files at once with one client
  subscribed to all of them. Turns per minute that stay flat as threads are added mean the
  server, not the agents, is the bottleneck.
- Upper bounds no user hits daily, such as 20 clients reconnecting at once, run only with
  `--stress`; the default reconnect is a user's 3 devices holding 10 threads each.
- `--quick` shortens every window for a per-PR or nightly check; `compare` refuses to mix quick
  and full runs. `--help` says which scenario to trust for what.
- Test macOS, Windows, and Linux with `--no-agent-scope`: Linux systemd agent scopes mask
  per-process polling paths that other platforms run.

On macOS the server's main thread and its database workers must stay above the programs they
compete with ([`macThreadPriority.ts`](../../apps/server/src/process/macThreadPriority.ts)). Every
statement needs a turn of both, so raising only one leaves writes waiting. macOS can accept a
request and ignore it, depending on what started the server: a QoS class works from a terminal and
does nothing under the desktop app, and nothing works under a `launchd` job without
`ProcessType` `Interactive`. So check the server the installed app or service started, not one from
your shell: `ps -M -p <server pid>` shows those threads at priority 37 and ordinary programs at 31.

## Client switch metrics

`report:client` builds the web app for production, seeds a server with replayed threads (no paid
model), a large diff, a pull request on a fake GitHub and a local page, and drives headless Chromium
like a person. `--help` lists the cases and groups `--cases` takes. It launches Playwright's
Chromium headless shell, which installing dependencies does not download; install it once per
machine for the pinned `playwright-core` with `node scripts/node_modules/playwright-core/cli.js
install --only-shell chromium`.

```sh
vp run report:wire run --out /tmp/before.json
# In the changed checkout
vp run report:wire run --out /tmp/after.json
vp run report:wire compare /tmp/before.json /tmp/after.json
```

- Bound bytes and rows before decoding. Represent skipped history as gaps only for clients
  that render them. Never detach visible fork ancestry. A page can start mid-run without a prompt.
- Keep raw command, tool and file-change bodies off snapshots. Stream command output through
  [CommandOutputHub](../../apps/server/src/orchestration-v2/CommandOutputHub.ts) before ingestion
  and only to expanded rows. Per-chunk events stall every thread.
- Seek indexes for cursors and recovery. Serialize log writes asynchronously.
  Coalesce background work per thread and ignore output deltas.

## Mobile switch metrics

Use [`vp run mobile:metrics`](../../scripts/metrics/mobile) on one device model with matching native
fingerprints and `--ab-rounds 2` or more. Dev supports render counts but tooling distorts heap growth.
Use iOS `--build release --soak <n>` for leaks. Android requires an attached emulator and dev build.

Nitro shares UIKit's thread. Mount first-screen atoms before app load, read synchronously and
submit rows in a layout effect. Measure the first Core Animation commit after `CellForItem`.
The next-frame mark can lag.

In `apps/mobile`, looping Reanimated commits can starve React under keyboard avoidance.
Use [Animated with the native driver](../../apps/mobile/src/features/threads/thread-work-log.tsx).
