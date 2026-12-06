import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

/**
 * Opt-in wire form: on each record (top-level array element, top-level object, or `item`), values
 * under `id`, `*Id`, and `*Ids` index the response's `ids` table. Both peers must apply this exact
 * rule; changing it needs a new opt-in (`compactItemFields=1`, or a new `accept*` key over WS).
 */
type JsonObject = { [key: string]: unknown };

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isIdKey = (key: string) => key === "id" || key.endsWith("Id");
const isIdListKey = (key: string) => key.endsWith("Ids");

function internRecordIds(container: JsonObject, ids: Array<string | number>): JsonObject {
  const index = new Map<string | number, number>();
  const ref = (value: unknown) => {
    if (typeof value !== "string" && typeof value !== "number") return value;
    let position = index.get(value);
    if (position === undefined) {
      position = ids.length;
      ids.push(value);
      index.set(value, position);
    }
    return position;
  };
  // Copies each record: unknown members can pass through encoding by reference.
  const internRecord = (record: JsonObject): JsonObject => {
    const out: JsonObject = {};
    for (const key in record) {
      const value = record[key];
      out[key] = isIdKey(key)
        ? ref(value)
        : isIdListKey(key) && Array.isArray(value)
          ? value.map(ref)
          : key === "item" && isObject(value)
            ? internRecord(value)
            : value;
    }
    return out;
  };
  const out: JsonObject = {};
  for (const key in container) {
    const value = container[key];
    out[key] = Array.isArray(value)
      ? value.map((record) => (isObject(record) ? internRecord(record) : record))
      : isObject(value)
        ? internRecord(value)
        : value;
  }
  return out;
}

// Mutates freshly parsed JSON in place; the client owns it and this avoids a copy.
function expandRecordIds(container: JsonObject, ids: ReadonlyArray<unknown>): void {
  const expandRecord = (record: JsonObject) => {
    for (const key in record) {
      const value = record[key];
      if (typeof value === "number") {
        if (isIdKey(key)) record[key] = ids[value];
      } else if (Array.isArray(value)) {
        if (isIdListKey(key)) {
          for (let i = 0; i < value.length; i++) {
            const entry = value[i];
            if (typeof entry === "number") value[i] = ids[entry];
          }
        }
      } else if (key === "item" && isObject(value)) {
        expandRecord(value);
      }
    }
  };
  for (const key in container) {
    const value = container[key];
    if (Array.isArray(value)) {
      for (const record of value) if (isObject(record)) expandRecord(record);
    } else if (isObject(value)) {
      expandRecord(value);
    }
  }
}

// `toCodecJson` turns `Schema.Unknown` into a recursive JSON check of the whole
// tree. The input is parsed JSON and the inner codec validates it anyway.
const ParsedJson = Schema.declare((_: unknown): _ is unknown => true, {
  toCodecJson: () => undefined,
});

const STREAMING_ITEM_TYPES = new Set(["reasoning", "assistant_message", "proposed_plan"]);
const NULLABLE_NON_INHERITED_ITEM_KEYS = ["nativeItemRef", "parentItemId", "title"] as const;
const INHERITED_NULLABLE_ITEM_KEYS = [
  "runId",
  "nodeId",
  "providerThreadId",
  "providerTurnId",
] as const;

interface ItemDeltaState {
  position: number;
  ordinal: number;
  threadId: unknown;
  runId: unknown;
  nodeId: unknown;
  providerThreadId: unknown;
  providerTurnId: unknown;
  updatedAtMs: number | undefined;
}

function makeItemDeltaState(): ItemDeltaState {
  return {
    position: -1,
    ordinal: -1,
    threadId: undefined,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    updatedAtMs: undefined,
  };
}

function toCanonicalIsoMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = DateTime.make(value);
  if (parsed._tag !== "Some") return undefined;
  return DateTime.formatIso(parsed.value) === value
    ? DateTime.toEpochMillis(parsed.value)
    : undefined;
}

function compactTurnItemObject(item: JsonObject, delta: ItemDeltaState): JsonObject {
  const out: JsonObject = { ...item };
  for (const key of NULLABLE_NON_INHERITED_ITEM_KEYS) {
    if (out[key] === null) delete out[key];
  }
  if (out.threadId !== undefined && out.threadId === delta.threadId) {
    delete out.threadId;
  } else if (out.threadId !== undefined) {
    delta.threadId = out.threadId;
  }
  for (const key of INHERITED_NULLABLE_ITEM_KEYS) {
    if (key in out) {
      if (out[key] === delta[key]) {
        delete out[key];
      } else {
        delta[key] = out[key];
      }
    }
  }
  if (typeof out.ordinal === "number") {
    const ordinal = out.ordinal;
    if (ordinal === delta.ordinal + 1) {
      delete out.ordinal;
    }
    delta.ordinal = ordinal;
  }
  if (out.status === "completed") delete out.status;
  if (typeof out.updatedAt === "string") {
    if (out.startedAt === out.updatedAt) delete out.startedAt;
    if (out.completedAt === out.updatedAt) delete out.completedAt;
    const ms = toCanonicalIsoMs(out.updatedAt);
    if (ms !== undefined) {
      if (
        delta.updatedAtMs !== undefined &&
        Number.isSafeInteger(ms) &&
        Number.isSafeInteger(delta.updatedAtMs) &&
        Number.isSafeInteger(ms - delta.updatedAtMs) &&
        DateTime.formatIso(DateTime.makeUnsafe(delta.updatedAtMs + (ms - delta.updatedAtMs))) ===
          out.updatedAt
      ) {
        out.updatedAt = ms - delta.updatedAtMs;
      }
      delta.updatedAtMs = ms;
    }
  }
  if (
    typeof out.type === "string" &&
    STREAMING_ITEM_TYPES.has(out.type) &&
    out.streaming === false
  ) {
    delete out.streaming;
  }
  if (
    out.type === "user_message" &&
    Array.isArray(out.attachments) &&
    out.attachments.length === 0
  ) {
    delete out.attachments;
  }
  return out;
}

function expandTurnItemObject(item: JsonObject, delta: ItemDeltaState): void {
  for (const key of NULLABLE_NON_INHERITED_ITEM_KEYS) {
    if (!(key in item)) item[key] = null;
  }
  if (!("threadId" in item) && delta.threadId !== undefined) {
    item.threadId = delta.threadId;
  } else if ("threadId" in item) {
    delta.threadId = item.threadId;
  }
  for (const key of INHERITED_NULLABLE_ITEM_KEYS) {
    if (!(key in item)) {
      item[key] = delta[key];
    } else {
      delta[key] = item[key];
    }
  }
  if (!("ordinal" in item)) {
    delta.ordinal += 1;
    item.ordinal = delta.ordinal;
  } else if (typeof item.ordinal === "number") {
    delta.ordinal = item.ordinal;
  }
  if (!("status" in item)) item.status = "completed";
  if (typeof item.updatedAt === "number" && delta.updatedAtMs !== undefined) {
    const ms = delta.updatedAtMs + item.updatedAt;
    delta.updatedAtMs = ms;
    item.updatedAt = DateTime.formatIso(DateTime.makeUnsafe(ms));
  } else if (typeof item.updatedAt === "string") {
    const ms = toCanonicalIsoMs(item.updatedAt);
    if (ms !== undefined) delta.updatedAtMs = ms;
  }
  if (typeof item.updatedAt === "string") {
    if (!("startedAt" in item)) item.startedAt = item.updatedAt;
    if (!("completedAt" in item)) item.completedAt = item.updatedAt;
  }
  if (
    typeof item.type === "string" &&
    STREAMING_ITEM_TYPES.has(item.type) &&
    !("streaming" in item)
  ) {
    item.streaming = false;
  }
  if (item.type === "user_message" && !("attachments" in item)) {
    item.attachments = [];
  }
}

function compactProjectedRow(row: JsonObject, delta: ItemDeltaState): JsonObject {
  const rawItem = row.item;
  if (!isObject(rawItem)) return row;
  const item = compactTurnItemObject(rawItem, delta);
  const out: JsonObject = { ...row, item };
  if (typeof out.position === "number") {
    const pos = out.position;
    if (pos === delta.position + 1) {
      delete out.position;
    }
    delta.position = pos;
  }
  if (out.visibility === "local") delete out.visibility;
  if (out.sourceThreadId === rawItem.threadId) delete out.sourceThreadId;
  if (out.sourceItemId === rawItem.id) delete out.sourceItemId;
  return out;
}

function expandProjectedRow(row: JsonObject, delta: ItemDeltaState): void {
  const rawItem = row.item;
  if (!isObject(rawItem)) return;
  expandTurnItemObject(rawItem, delta);
  if (!("position" in row)) {
    delta.position += 1;
    row.position = delta.position;
  } else if (typeof row.position === "number") {
    delta.position = row.position;
  }
  if (!("visibility" in row)) row.visibility = "local";
  if (!("sourceThreadId" in row)) row.sourceThreadId = rawItem.threadId;
  if (!("sourceItemId" in row)) row.sourceItemId = rawItem.id;
}

function compactContainerItemFields(container: JsonObject): JsonObject {
  let changed = false;
  const out: JsonObject = { ...container };
  for (const arrayKey of ["items", "visibleTurnItems"] as const) {
    const arr = out[arrayKey];
    if (Array.isArray(arr) && arr.length > 0) {
      const delta = makeItemDeltaState();
      out[arrayKey] = arr.map((row) => (isObject(row) ? compactProjectedRow(row, delta) : row));
      changed = true;
    }
  }
  if (Array.isArray(out.turnItems) && out.turnItems.length > 0) {
    const delta = makeItemDeltaState();
    out.turnItems = out.turnItems.map((item) =>
      isObject(item) ? compactTurnItemObject(item, delta) : item,
    );
    changed = true;
  }
  return changed ? out : container;
}

function expandContainerItemFields(container: JsonObject): void {
  for (const arrayKey of ["items", "visibleTurnItems"] as const) {
    const arr = container[arrayKey];
    if (Array.isArray(arr)) {
      const delta = makeItemDeltaState();
      for (const row of arr) if (isObject(row)) expandProjectedRow(row, delta);
    }
  }
  if (Array.isArray(container.turnItems)) {
    const delta = makeItemDeltaState();
    for (const item of container.turnItems) {
      if (isObject(item)) expandTurnItemObject(item, delta);
    }
  }
}

/**
 * Adds the optional ID table and optional lossless turn-item field compaction to a snapshot-shaped
 * schema. `container` returns the key whose value holds the records, `null` when records sit at the
 * top level, or `undefined` when the value has no records (other stream item kinds).
 */
export const withRecordIdTable = <S extends Schema.Top>(
  schema: S,
  container: (value: JsonObject) => string | null | undefined,
) => {
  const codec = Schema.toCodecJson(schema);
  type Encoded = typeof codec.Encoded;
  return ParsedJson.pipe(
    Schema.decodeTo(codec, {
      decode: SchemaGetter.transform((raw: unknown): Encoded => {
        if (!isObject(raw)) return raw as Encoded;
        const hasIds = Array.isArray(raw.ids);
        const hasCompactItems = raw.compactItemFields === true;
        if (!hasIds && !hasCompactItems) return raw as Encoded;
        const ids: ReadonlyArray<unknown> | undefined = hasIds
          ? (raw.ids as ReadonlyArray<unknown>)
          : undefined;
        if (hasIds) delete raw.ids;
        if (hasCompactItems) delete raw.compactItemFields;
        const key = container(raw);
        const target = key === null ? raw : key === undefined ? undefined : raw[key];
        if (isObject(target)) {
          // Expand compact item fields BEFORE ID expansion so omitted sourceThreadId/sourceItemId
          // inherit the interned ID index and get expanded together with item.threadId/item.id.
          if (hasCompactItems) expandContainerItemFields(target);
          if (ids !== undefined) expandRecordIds(target, ids);
        }
        return raw as Encoded;
      }),
      encode: SchemaGetter.transform((encoded: Encoded): unknown => {
        if (!isObject(encoded)) return encoded;
        const wantIds = encoded.idTable === true;
        const wantCompactItems = encoded.compactItemFields === true;
        if (!wantIds && !wantCompactItems) return encoded;
        const { idTable: _idTable, compactItemFields: _compactItemFields, ...rest } = encoded;
        const key = container(rest);
        if (key === undefined) return rest;
        const target = key === null ? rest : rest[key];
        if (!isObject(target)) return rest;
        const ids: Array<string | number> = [];
        let nextTarget = wantIds ? internRecordIds(target, ids) : target;
        if (wantCompactItems) {
          nextTarget = compactContainerItemFields(nextTarget);
        }
        const markers = {
          ...(wantIds ? { ids } : {}),
          ...(wantCompactItems ? { compactItemFields: true as const } : {}),
        };
        if (key === null) return { ...nextTarget, ...markers };
        return { ...rest, [key]: nextTarget, ...markers };
      }),
    }),
  );
};
