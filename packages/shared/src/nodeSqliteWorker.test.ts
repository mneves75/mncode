// The Bun desktop and Mac CLI builds load nodeSqliteWorker.cjs, a copy of the worker source inlined
// in nodeSqliteClient.ts. CI runs neither build, so run the client's tests against the copy too.
import "./nodeSqliteClient.test.ts";

// Read each time a worker starts, so it applies to every imported test.
(globalThis as { __T3CODE_BUN_AOT__?: boolean }).__T3CODE_BUN_AOT__ = true;
