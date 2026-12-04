import type { APIRoute } from "astro";

import { ANDROID_PLAY_STORE_URL, GITHUB_REPOSITORY_URL, IOS_APP_STORE_URL } from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a plain index that tells AI agents which domain and links are official.
export const GET: APIRoute = () => {
  const body = `# mncode

> ${SITE_TAGLINE}. mncode is an independent, MIT-licensed fork of T3 Code. It runs Claude Code, Codex, OpenCode, Grok Build, Antigravity, and other coding agents from one desktop, web, and mobile app.

The mncode source and releases are hosted at ${GITHUB_REPOSITORY_URL}. The t3.codes website, app.t3.codes web app, t3 package on npm, and linked app-store listings belong to upstream T3 Code.

## mncode links

- [Source code](${GITHUB_REPOSITORY_URL}): the MIT-licensed repository
- [Releases](${GITHUB_REPOSITORY_URL}/releases): release builds and changelogs
- [Build and install instructions](${GITHUB_REPOSITORY_URL}#building-and-running-from-source)

## Upstream links

- [Documentation](${absoluteUrl("/docs")}): the user guide and its [agent index](${absoluteUrl("/docs/llms.txt")})
- [Downloads](${absoluteUrl("/download")})
- [Web app](https://app.t3.codes)
- [npm package](https://www.npmjs.com/package/t3): run \`npx t3@latest\`
- [iOS app](${IOS_APP_STORE_URL})
- [Android app](${ANDROID_PLAY_STORE_URL})

## Policies

- [Security policy](${absoluteUrl("/security-policy")})
- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms of service](${absoluteUrl("/terms-of-service")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
