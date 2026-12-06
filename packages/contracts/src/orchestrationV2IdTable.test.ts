import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { withRecordIdTable } from "./orchestrationV2IdTable.ts";

const Page = withRecordIdTable(
  Schema.Struct({
    rows: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        count: Schema.Number,
        parentIds: Schema.Array(Schema.String),
        mergedId: Schema.optional(Schema.String),
        item: Schema.Struct({ ownerId: Schema.NullOr(Schema.String), legacyId: Schema.Number }),
      }),
    ),
    idTable: Schema.optionalKey(Schema.Literal(true)),
  }),
  () => null,
);
const encode = Schema.encodeSync(Schema.toCodecJson(Page));
const decode = Schema.decodeUnknownSync(Schema.toCodecJson(Page));

describe("record ID table", () => {
  it("interns record ID slots and restores them exactly, numbers included", () => {
    const value = {
      rows: [
        { id: "row:a", count: 7, parentIds: ["row:b"], item: { ownerId: "row:b", legacyId: 3 } },
        { id: "row:b", count: 3, parentIds: [], item: { ownerId: null, legacyId: 0 } },
      ],
    };
    const wire = JSON.parse(JSON.stringify(encode({ ...value, idTable: true })));

    expect(wire).toEqual({
      rows: [
        { id: 0, count: 7, parentIds: [1], item: { ownerId: 1, legacyId: 2 } },
        { id: 1, count: 3, parentIds: [], item: { ownerId: null, legacyId: 3 } },
      ],
      ids: ["row:a", "row:b", 3, 0],
    });
    expect(decode(wire)).toEqual(value);
    // The table is consumed, so a second decode of the same object cannot remap numbers.
    expect(decode(wire)).toEqual(value);
  });

  it("sends and reads the plain form without the marker", () => {
    const value = {
      rows: [{ id: "row:a", count: 1, parentIds: [], item: { ownerId: null, legacyId: 1 } }],
    };

    expect(encode(value)).toEqual(value);
    expect(decode(value)).toEqual(value);
  });

  it("losslessly compacts and restores default turn item fields alongside idTable", () => {
    const ItemPage = withRecordIdTable(
      Schema.Struct({
        items: Schema.Array(
          Schema.Struct({
            position: Schema.Number,
            visibility: Schema.String,
            sourceThreadId: Schema.String,
            sourceItemId: Schema.String,
            item: Schema.Struct({
              id: Schema.String,
              threadId: Schema.String,
              runId: Schema.NullOr(Schema.String),
              nodeId: Schema.NullOr(Schema.String),
              providerThreadId: Schema.NullOr(Schema.String),
              providerTurnId: Schema.NullOr(Schema.String),
              nativeItemRef: Schema.NullOr(Schema.String),
              parentItemId: Schema.NullOr(Schema.String),
              status: Schema.String,
              title: Schema.NullOr(Schema.String),
              startedAt: Schema.NullOr(Schema.String),
              completedAt: Schema.NullOr(Schema.String),
              updatedAt: Schema.String,
              type: Schema.String,
              streaming: Schema.optional(Schema.Boolean),
            }),
          }),
        ),
        idTable: Schema.optionalKey(Schema.Literal(true)),
        compactItemFields: Schema.optionalKey(Schema.Literal(true)),
      }),
      () => null,
    );
    const encodeItems = Schema.encodeSync(Schema.toCodecJson(ItemPage));
    const decodeItems = Schema.decodeUnknownSync(Schema.toCodecJson(ItemPage));
    const ts = "2026-06-01T12:00:00.000Z";
    const value = {
      items: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: "t:1",
          sourceItemId: "i:1",
          item: {
            id: "i:1",
            threadId: "t:1",
            runId: null,
            nodeId: "n:1",
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            status: "completed",
            title: null,
            startedAt: ts,
            completedAt: ts,
            updatedAt: ts,
            type: "reasoning",
            streaming: false,
          },
        },
      ],
    };
    const wire = JSON.parse(
      JSON.stringify(encodeItems({ ...value, idTable: true, compactItemFields: true })),
    );
    expect(wire.compactItemFields).toBe(true);
    expect(wire.items[0].visibility).toBeUndefined();
    expect(wire.items[0].sourceThreadId).toBeUndefined();
    expect(wire.items[0].sourceItemId).toBeUndefined();
    expect(wire.items[0].item.parentItemId).toBeUndefined();
    expect(wire.items[0].item.status).toBeUndefined();
    expect(wire.items[0].item.startedAt).toBeUndefined();
    expect(wire.items[0].item.completedAt).toBeUndefined();
    expect(wire.items[0].item.streaming).toBeUndefined();
    expect(decodeItems(wire)).toEqual(value);
  });

  it("round-trips multi-item delta inheritance across null transitions and timestamps", () => {
    const MultiItemPage = withRecordIdTable(
      Schema.Struct({
        items: Schema.Array(
          Schema.Struct({
            position: Schema.Number,
            visibility: Schema.String,
            sourceThreadId: Schema.String,
            sourceItemId: Schema.String,
            item: Schema.Struct({
              id: Schema.String,
              threadId: Schema.String,
              runId: Schema.NullOr(Schema.String),
              nodeId: Schema.NullOr(Schema.String),
              providerThreadId: Schema.NullOr(Schema.String),
              providerTurnId: Schema.NullOr(Schema.String),
              nativeItemRef: Schema.NullOr(Schema.String),
              parentItemId: Schema.NullOr(Schema.String),
              ordinal: Schema.Number,
              status: Schema.String,
              title: Schema.NullOr(Schema.String),
              startedAt: Schema.NullOr(Schema.String),
              completedAt: Schema.NullOr(Schema.String),
              updatedAt: Schema.String,
              type: Schema.String,
            }),
          }),
        ),
        idTable: Schema.optionalKey(Schema.Literal(true)),
        compactItemFields: Schema.optionalKey(Schema.Literal(true)),
      }),
      () => null,
    );
    const enc = Schema.encodeSync(Schema.toCodecJson(MultiItemPage));
    const dec = Schema.decodeUnknownSync(Schema.toCodecJson(MultiItemPage));
    const value = {
      items: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: "t:1",
          sourceItemId: "i:1",
          item: {
            id: "i:1",
            threadId: "t:1",
            runId: "r:1",
            nodeId: "n:1",
            providerThreadId: "pt:1",
            providerTurnId: "pturn:1",
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: "2026-06-01T12:00:00.000Z",
            completedAt: "2026-06-01T12:00:00.000Z",
            updatedAt: "2026-06-01T12:00:00.000Z",
            type: "command_execution",
          },
        },
        {
          position: 1,
          visibility: "local",
          sourceThreadId: "t:1",
          sourceItemId: "i:2",
          item: {
            id: "i:2",
            threadId: "t:1",
            runId: "r:1",
            nodeId: "n:1",
            providerThreadId: "pt:1",
            providerTurnId: "pturn:1",
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "completed",
            title: "Run tests",
            startedAt: "2026-06-01T12:00:05.000Z",
            completedAt: "2026-06-01T12:00:05.000Z",
            updatedAt: "2026-06-01T12:00:05.000Z",
            type: "command_execution",
          },
        },
        {
          position: 4,
          visibility: "shared",
          sourceThreadId: "t:2",
          sourceItemId: "i:3",
          item: {
            id: "i:3",
            threadId: "t:1",
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: "i:2",
            ordinal: 10,
            status: "failed",
            title: null,
            startedAt: null,
            completedAt: null,
            updatedAt: "2026-06-01T12:00:10.000Z",
            type: "command_execution",
          },
        },
      ],
    };
    const wire = JSON.parse(
      JSON.stringify(enc({ ...value, idTable: true, compactItemFields: true })),
    );
    expect(wire.items[1].position).toBeUndefined();
    expect(wire.items[1].item.ordinal).toBeUndefined();
    expect(wire.items[1].item.runId).toBeUndefined();
    expect(wire.items[1].item.updatedAt).toBe(5000);
    expect(wire.items[2].item.runId).toBeNull();
    expect(wire.items[2].item.startedAt).toBeNull();
    expect(dec(wire)).toEqual(value);
  });

  it("skips updatedAt delta encoding when subtracting extreme timestamps would lose precision", () => {
    const ExtremePage = withRecordIdTable(
      Schema.Struct({
        items: Schema.Array(
          Schema.Struct({
            position: Schema.Number,
            visibility: Schema.String,
            sourceThreadId: Schema.String,
            sourceItemId: Schema.String,
            item: Schema.Struct({
              id: Schema.String,
              threadId: Schema.String,
              runId: Schema.NullOr(Schema.String),
              nodeId: Schema.NullOr(Schema.String),
              providerThreadId: Schema.NullOr(Schema.String),
              providerTurnId: Schema.NullOr(Schema.String),
              nativeItemRef: Schema.NullOr(Schema.String),
              parentItemId: Schema.NullOr(Schema.String),
              ordinal: Schema.Number,
              status: Schema.String,
              title: Schema.NullOr(Schema.String),
              startedAt: Schema.NullOr(Schema.String),
              completedAt: Schema.NullOr(Schema.String),
              updatedAt: Schema.String,
              type: Schema.String,
            }),
          }),
        ),
        idTable: Schema.optionalKey(Schema.Literal(true)),
        compactItemFields: Schema.optionalKey(Schema.Literal(true)),
      }),
      () => null,
    );
    const enc = Schema.encodeSync(Schema.toCodecJson(ExtremePage));
    const dec = Schema.decodeUnknownSync(Schema.toCodecJson(ExtremePage));
    const t0 = DateTime.formatIso(DateTime.makeUnsafe(-8_000_000_000_000_000));
    const t1 = DateTime.formatIso(DateTime.makeUnsafe(8_000_000_000_000_001));
    const value = {
      items: [
        {
          position: 0,
          visibility: "local",
          sourceThreadId: "t:1",
          sourceItemId: "i:1",
          item: {
            id: "i:1",
            threadId: "t:1",
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 0,
            status: "completed",
            title: null,
            startedAt: t0,
            completedAt: t0,
            updatedAt: t0,
            type: "reasoning",
          },
        },
        {
          position: 1,
          visibility: "local",
          sourceThreadId: "t:1",
          sourceItemId: "i:2",
          item: {
            id: "i:2",
            threadId: "t:1",
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "completed",
            title: null,
            startedAt: t1,
            completedAt: t1,
            updatedAt: t1,
            type: "reasoning",
          },
        },
      ],
    };
    const wire = JSON.parse(
      JSON.stringify(enc({ ...value, idTable: true, compactItemFields: true })),
    );
    expect(wire.items[1].item.updatedAt).toBe(t1);
    expect(dec(wire)).toEqual(value);
  });
});
