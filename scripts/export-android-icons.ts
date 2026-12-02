#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

const ADAPTIVE_CANVAS = 432;
const SPLASH_CANVAS = 1152;
const OUTPUT_DIRECTORY = "apps/mobile/assets";

class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const rasterize = (layer: string, svg: string, size: number) =>
  Effect.tryPromise({
    try: () => sharp(Buffer.from(svg), { density: 300 }).resize(size, size).png().toBuffer(),
    catch: (cause) => new AndroidIconRenderError({ layer, cause }),
  });

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "..");
  const icon = yield* fs.readFileString(path.join(repositoryRoot, "assets/icon.svg"));
  // The Android mask supplies the corners. The monochrome icon uses the foreground's alpha.
  const squareIcon = icon.replace(' rx="14"', "");
  const background = yield* rasterize(
    "background",
    squareIcon.replace(/<path[^>]*\/>/, ""),
    ADAPTIVE_CANVAS,
  );
  const foreground = yield* rasterize(
    "foreground",
    icon.replace(/<rect[^>]*\/>/, ""),
    ADAPTIVE_CANVAS,
  );
  const splash = yield* rasterize("splash", squareIcon, SPLASH_CANVAS);
  const outputs = [
    ["android-icon-foreground.png", foreground],
    ["android-icon-mark.png", foreground],
    ["android-icon-background-dev.png", background],
    ["android-icon-background-nightly.png", background],
    ["android-splash-icon-dev.png", splash],
    ["android-splash-icon-nightly.png", splash],
    ["android-splash-icon-prod.png", splash],
  ] as const;
  for (const [name, contents] of outputs) {
    yield* fs.writeFile(path.join(repositoryRoot, OUTPUT_DIRECTORY, name), contents);
    yield* Console.log("wrote " + OUTPUT_DIRECTORY + "/" + name);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
