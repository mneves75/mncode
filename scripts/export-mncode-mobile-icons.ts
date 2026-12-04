import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

import { MOBILE_ICON_COLORS } from "./lib/mncode-mobile-icons.ts";

class MobileIconRenderError extends Schema.TaggedError<MobileIconRenderError>()(
  "MobileIconRenderError",
  { icon: Schema.String, cause: Schema.Defect() },
) {}

async function renderIcon(mark: Buffer, size: number, markWidth: number, background: string) {
  const overlay = await sharp(mark, { density: 900 }).resize(markWidth).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background } })
    .composite([{ input: overlay, gravity: "centre" }])
    .png()
    .toBuffer();
}

const exportIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const assets = path.resolve(import.meta.dirname, "../apps/mobile/assets");
  const directory = path.join(assets, "mncode");
  const mark = Buffer.from(yield* fs.readFile(path.join(assets, "widget/T3Mark.svg")));
  yield* fs.makeDirectory(directory, { recursive: true });

  for (const [variant, color] of Object.entries(MOBILE_ICON_COLORS)) {
    const icon = yield* Effect.tryPromise({
      try: async () => {
        const image = await renderIcon(mark, 1024, 672, color);
        return sharp(image).removeAlpha().png().toBuffer();
      },
      catch: (cause) => new MobileIconRenderError({ icon: variant, cause }),
    });
    yield* fs.writeFile(path.join(directory, `${variant}.png`), icon);
  }

  // The mark stays inside the Android adaptive, themed, and splash masks.
  const androidMark = yield* Effect.tryPromise({
    try: () => renderIcon(mark, 1152, 600, "transparent"),
    catch: (cause) => new MobileIconRenderError({ icon: "mark", cause }),
  });
  yield* fs.writeFile(path.join(directory, "mark.png"), androidMark);
});

exportIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
