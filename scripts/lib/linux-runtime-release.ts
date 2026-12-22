import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  cliReleaseAssetUrlForTag,
  cliReleaseTagCandidates,
  parseChecksums,
} from "@t3tools/shared/cliRelease";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";

export class MissingLinuxRuntime extends Schema.TaggedError<MissingLinuxRuntime>()(
  "MissingLinuxRuntime",
  { version: Schema.String },
) {
  override get message() {
    return (
      "Missing Linux x64 release for mncode " +
      this.version +
      ". Publish the matching archive and SHA256SUMS before packaging this Mac build."
    );
  }
}

export const requireLinuxRuntimeRelease = Effect.fn("requireLinuxRuntimeRelease")(function* (
  version: string,
) {
  const archive = cliArchiveFileName(version, "linux-x64");
  const client = yield* HttpClient.HttpClient;
  for (const tag of cliReleaseTagCandidates(version)) {
    const checksums = yield* client.get(cliReleaseAssetUrlForTag(tag, CLI_RELEASE_CHECKSUMS_FILE));
    if (checksums.status === 404) continue;
    if (checksums.status !== 200 || !parseChecksums(yield* checksums.text).has(archive)) break;
    const response = yield* client.head(cliReleaseAssetUrlForTag(tag, archive));
    if (response.status === 200) return;
    break;
  }
  return yield* new MissingLinuxRuntime({ version });
}, Effect.timeout("30 seconds"));
