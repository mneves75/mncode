import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

import { MOBILE_ICON_CHANNELS, MOBILE_ICON_COLORS } from "./lib/mncode-mobile-icons.ts";

// Android and the splash screen take flat images, so they are drawn from the same Icon Composer
// layers iOS and the desktop app use. Glass and lighting effects exist only on Apple platforms.

class MobileIconRenderError extends Schema.TaggedError<MobileIconRenderError>()(
  "MobileIconRenderError",
  { icon: Schema.String, cause: Schema.Defect() },
) {}

const IconComposerProject = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({
      layers: Schema.Array(
        Schema.Struct({
          "image-name": Schema.String,
          position: Schema.optional(
            Schema.Struct({
              scale: Schema.Number,
              "translation-in-points": Schema.Tuple([Schema.Number, Schema.Number]),
            }),
          ),
        }),
      ),
    }),
  ),
});

const decodeIconComposerProject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(IconComposerProject),
);

interface Layer {
  readonly svg: Buffer;
  readonly scale: number;
  readonly translation: readonly [number, number];
}

const ICON_POINTS = 1024;
// Android keeps the middle 72dp of a 108dp adaptive layer visible under every mask.
const ADAPTIVE_SAFE_ZONE = 72 / 108;

/** Paints layers bottom-up; `zoom` shrinks the whole artboard around the centre. */
async function paint(layers: ReadonlyArray<Layer>, size: number, zoom: number, background: string) {
  const composites = await Promise.all(
    layers.map(async (layer) => {
      // Layer SVGs are 128-unit artboards placed at `scale` points per unit on a 1024pt icon.
      const width = Math.round(((128 * layer.scale) / ICON_POINTS) * size * zoom);
      const rendered = sharp(layer.svg, { density: 72 * (width / 128) }).resize(width, width);
      const shift = (size / ICON_POINTS) * zoom;
      const left = Math.round((size - width) / 2 + layer.translation[0] * shift);
      const top = Math.round((size - width) / 2 + layer.translation[1] * shift);
      if (width <= size) return { input: await rendered.png().toBuffer(), left, top };
      // A layer drawn past the icon's edge (scale above 8) is cut to the canvas.
      const input = await sharp(await rendered.png().toBuffer())
        .extract({ left: -left, top: -top, width: size, height: size })
        .png()
        .toBuffer();
      return { input, left: 0, top: 0 };
    }),
  );
  const canvas = sharp({ create: { width: size, height: size, channels: 4, background } });
  return canvas.composite(composites).png().toBuffer();
}

const exportIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const output = path.join(repoRoot, "apps/mobile/assets/mncode");
  yield* fs.makeDirectory(output, { recursive: true });

  const render = (icon: string, run: () => Promise<Buffer>) =>
    Effect.tryPromise({ try: run, catch: (cause) => new MobileIconRenderError({ icon, cause }) });

  for (const [variant, channel] of Object.entries(MOBILE_ICON_CHANNELS)) {
    const bundle = path.join(repoRoot, "assets", channel, "app-icon.icon");
    const project = yield* decodeIconComposerProject(
      yield* fs.readFileString(path.join(bundle, "icon.json")),
    );
    // Groups and their layers are listed front to back.
    const groups = yield* Effect.forEach(project.groups.toReversed(), (group) =>
      Effect.forEach(group.layers.toReversed(), (layer) =>
        Effect.map(
          fs.readFile(path.join(bundle, "Assets", layer["image-name"])),
          (svg): Layer => ({
            svg: Buffer.from(svg),
            scale: layer.position?.scale ?? 8,
            translation: layer.position?.["translation-in-points"] ?? [0, 0],
          }),
        ),
      ),
    );
    // The back group is the backdrop; everything in front of it is the mark.
    const [backdrop = [], ...front] = groups;
    const mark = front.flat();
    const color = MOBILE_ICON_COLORS[variant as keyof typeof MOBILE_ICON_COLORS];

    const flat = yield* render(variant, async () =>
      sharp(await paint([...backdrop, ...mark], 1024, 1, color))
        .removeAlpha()
        .png()
        .toBuffer(),
    );
    yield* fs.writeFile(path.join(output, `${variant}.png`), flat);

    const background = yield* render(`${variant}-background`, async () =>
      sharp(await paint(backdrop, 1024, 1, color))
        .removeAlpha()
        .png()
        .toBuffer(),
    );
    yield* fs.writeFile(path.join(output, `${variant}-background.png`), background);

    const foreground = yield* render(`${variant}-foreground`, () =>
      paint(mark, 1024, ADAPTIVE_SAFE_ZONE, "transparent"),
    );
    yield* fs.writeFile(path.join(output, `${variant}-foreground.png`), foreground);

    // Notifications, themed icons, quick actions and the Android splash share one mark.
    if (variant === "production") {
      yield* fs.writeFile(path.join(output, "mark.png"), foreground);
    }
  }
});

exportIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
