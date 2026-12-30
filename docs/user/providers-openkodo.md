# OpenKodo

Use your [OpenKodo](https://openkodo.ai/dashboard) subscription and models inside mncode through a dedicated **OpenKodo** provider (`openkodo`).

## Setup

1. Create an API key (`ok_live_...`) at [openkodo.ai/dashboard](https://openkodo.ai/dashboard).
2. Open **Settings → Providers** on your environment (or click **Add provider → OpenKodo** to add another account).
3. Paste the key into **API key**. mncode stores it encrypted, redacts it from logs, and scrubs `ok_live_` tokens from feedback telemetry. You can also supply `OPENKODO_API_KEY` in the server environment.

## Choose an agent harness

OpenKodo is an LLM gateway rather than a standalone CLI, so each instance runs through an installed coding-agent harness configured under **Launch settings → Agent harness**:

- **Pi** (default) and **OpenCode**: support every active OpenKodo chat model via OpenAI-compatible chat completions.
- **Claude Code**: lists models compatible with OpenKodo's Anthropic Messages endpoint.
- **Codex**: lists models compatible with OpenKodo's Responses endpoint.

If a harness binary is installed outside your default `PATH`, set **Command**. For **Pi**, **Claude Code**, and **Codex**, pass extra CLI flags in **Launch arguments** (**OpenCode** does not accept custom launch arguments).

## Base URL

Leave **Base URL** blank to use `https://api.openkodo.ai`. Custom values must use `http://` or `https://` without embedded credentials, query strings, or hash fragments; trailing slashes and `/v1` suffixes are normalized automatically. Changing **Base URL** clears any previously saved API key so it is never sent to a different host.

## Usage limits and background writing

- **Usage → Limits**: displays live **5 hours**, **7 days**, and monthly **Plan** bars from `GET /api/plugin/usage`, along with a link to the OpenKodo dashboard.
- **Text generators (background writing)**: open **Settings → Providers → Text generators → Add generator** and select the **OpenKodo** preset (`https://api.openkodo.ai/v1`) to generate thread titles and commit messages without starting a coding agent.
