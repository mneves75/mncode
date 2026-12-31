# MCP servers and skills

In **Settings → Tools**, select the environment and **All projects**. Choose **Add server** for a new configuration or **Found in your agents → Add** to copy an existing one. Both apply to the whole environment. For [one project](#per-project), ask an agent to add the server there.

Mark credentials **Secret**. Supply keys and sign in again on each host. To connect another app to T3 Code see [Outside agents](./outside-agents.md).

Command servers normally start on demand. Enable **Start with every session** for file watchers or ports. Codex picks up changes on the next message after background work finishes. For stale tools or startup failures run **Restart agent session** in the command palette.

## MCP servers

To edit `~/.t3/userdata/settings.json` on the host, use lowercase names starting with a letter, up to 48 letters, digits, underscores or hyphens. Names `t3-code` and `t3-code-direct` are reserved. Use variable references for secrets. Invalid JSON can reset behavior to defaults until fixed.

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

T3 Code fills in variables when an agent session starts, from the environment T3 Code runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask an agent to set its keys again. T3 Code reads a value you write as written: a key typed into the
file reaches the server as written. Header values and OAuth client secrets show hidden in the app,
and the next settings save moves them to the secret store.

Most servers that sign in with OAuth need nothing more: the first agent session that uses one shows
a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with
them yourself. In Settings → Tools, edit the server and fill in **OAuth client**, or give that
client's ID and secret under `oauth` in the file, the secret as a `${NAME}` variable or saved by an
agent like any other key:

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

T3 Code signs in to such servers itself through its MCP gateway, and every agent that gets your
servers reaches them through T3 Code, which keeps the sign-in out of the agent's config. If an agent
was already signed in to a server you added here, sign in once more in T3 Code. To leave sign-in to
an agent, keep the server in that agent's own config instead.

The gateway also starts your mncode command servers on demand, for every agent that gets them. The
first session starts the server and saves the tool list the agent receives. Later sessions in the same project,
including other worktrees, see those tools immediately and start the server on first use.
Changing the server or its environment can require a new list. Servers that return a list
in multiple pages start with every session because the next page can depend on that process.

After 15 minutes, or longer if the server requests it, the next session that uses the server
refreshes the list in the background. If the tool list is empty, more than four hours old,
or the server reported a change and never sent a new list, the next session starts the server
to get a new list. Each session has its own process, so the server can ask for consent again
when it starts. If a connected server exits, the next call starts a new process. If startup
fails, open the command palette and select **Restart agent session**, or start a new thread.

A server stops soon after the agent that used it disconnects, or after about ten minutes if mncode
can't tell, and starts again on the next call. Changing or switching off a server stops it in open sessions too.
Codex picks up changes to servers in **Settings → Tools** on your next message in the same thread.
If the thread has background work, Codex waits until the first new message after that work finishes.
For other agents, select **Restart agent session** if the change hasn't taken effect.

An OpenCode 2 server set by URL starts command servers itself, with every session, and Codex starts
them itself when an administrator manages its settings.

Servers an agent loads from its own config start as that agent starts them; add one to mncode to
start it on demand. Claude also handles startup for mncode's servers if an administrator manages MCP servers,
your settings allow or deny specific servers, your project sets `env` in Claude settings, or launch
flags change which servers or settings Claude loads.

If a server must start right away, such as to watch files or open a port, edit it in Settings → Tools
and turn on **Start with every session**. A server only one project uses has its
own choice; select the project first.

Set `"enabled": false` on a server to switch it off without removing it. The names `mncode` and
`mncode-direct` (and legacy `t3-code` and `t3-code-direct`) are reserved for mncode's own servers.

These servers come on top of the ones each agent loads from its own config, which T3 Code never
edits. Claude, Codex, Grok Build, OpenCode, GitHub Copilot and the ACP agents (such as Kiro and Antigravity) get
them. An ACP agent that doesn't support URL servers gets only the command ones, plus the servers
T3 Code signed in to through the MCP gateway. OpenCode 1.x gets
them only when T3 Code starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Only Claude, Codex, OpenCode and GitHub Copilot apply it; other agents have no way to hide one skill, so they
can still use it.

## Per project

Select a project in **Settings → Tools** to edit, remove or sign in to its existing servers. To add a server manually, use the project ID under `projectSettingsOverrides` in `settings.json`.

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides.
