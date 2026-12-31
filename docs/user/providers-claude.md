# Claude

Choose **Set up** on Welcome or **Settings → Providers → Claude Code**. Choose **Claude subscription** or **Anthropic Console** and sign in at claude.ai. For a remote host paste the returned code into T3 Code. Alternatively run `claude auth login` there.

## Multiple accounts and presets

Isolate separate Claude accounts or router presets with distinct `CLAUDE_CONFIG_DIR` directories:

```bash
mkdir -p ~/.claude_personal
CLAUDE_CONFIG_DIR=~/.claude_personal claude auth login
```

Add a second Claude instance with **Add provider** in **Settings → Providers**, pointing **Config folder** to `~/.claude_personal` (leave empty for the default directory). Always use `CLAUDE_CONFIG_DIR` rather than `HOME` so system keychain paths stay intact.

- Existing threads can only switch between Claude instances sharing the same config directory.
- Put API keys and endpoint overrides in **Environment variables** (not **Launch arguments**).
- Paths in `--settings` and `--append-system-prompt-file` expand `~` to the server's home directory; other relative paths resolve from the thread's workspace.

## Compact long conversations

- **Auto-compact threshold**: Set **Auto-compact after** (`100000`–`1000000` tokens) in the Claude instance settings to trigger summarization earlier without changing the model's context window.
- **Background compaction** in **Settings → Labs** lets T3 prepare a summary on a copy of the conversation. Each summary [counts toward Claude usage](https://code.claude.com/docs/en/settings-reference#precomputecompactionenabled), even if you never use it. Set `"precomputeCompactionEnabled": false` in Claude's settings to skip background summaries while keeping automatic and manual compaction. While a server the agent started is running, such as a dev server or a database, Claude compacts the conversation in place, because switching to the copy would stop that server.
- **Manual compaction**: Send `/compact` in chat.
- **Idle compaction (>200k tokens)**: Configure **Settings → Providers → Advanced → Compact idle threads** (overridable per instance):
  - **When you return** (default): Shows a **Compact** chip next to Send once Claude's prompt cache expires (~1 hour on subscriptions, 5 min on API/Bedrock/Vertex). Click it to switch to **Keep** if you want full history.
  - **Before the cache expires (beta)**: Automatically sends `/compact` shortly before the cache expires while history is still cached (falls back to **When you return** if missed).
  - **Never**: Disables idle compaction prompts.
  - **Scheduled tasks**: After a task continues a thread, T3 Code sends `/compact` right away when the next scheduled run in the same conversation comes after the cache expires. Runs started by a webhook do not trigger this. **Never** turns this off.

## Steering, usage limits, and tasks

- **Steering**: When you steer, T3 immediately asks Claude to move eligible shell commands and subagents to the background. Claude can then read your message while the work continues. The thread keeps waiting for the moved work. Other tools may need to finish first. If Claude exits or drops the message, T3 queues it for the next turn.
- **Unanswered questions**: Claude waits for your answer, and so do follow-ups you queued. If only messages from other threads, delegated results, or scheduled runs are queued, Claude stops waiting so they can run. The question stays open, and Claude gets your answer as a new message. A question from a delegated task always waits for its answer.
- **Usage limits**: Mid-turn limit hits display the window and reset time; Claude holds the turn until reset, or you can stop and resume later.
- **Task lists**: Add `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` in the instance's **Environment variables** to show Claude's task list progress in web and desktop threads.
- **Auto mode**: Uses Claude Code's native auto mode (disabled if `disableAutoMode` is set in Claude's managed, user, or project settings). See [Permission modes](./permission-modes.md).

## Skills and MCP sign-in

- **Skills**: Loaded from `<CLAUDE_CONFIG_DIR>/skills`, the project's `.claude/skills` in **Full access** (config dir wins on name collisions), and enabled Claude plugins (e.g. `plugin:review`). Invoke via `$`. Send `disable-model-invocation` skills one per message.
- **Checkout settings**: Below **Full access**, Claude ignores the checkout's `.claude` settings, hooks, commands, skills, and `.mcp.json`, so opening a repository doesn't run its code. Your settings in `CLAUDE_CONFIG_DIR` still apply. Generated commit messages and PR text always ignore the checkout's settings.
- **MCP OAuth**: When a Claude MCP server needs sign-in, open **Settings → Tools**, select **Sign in** next to the server, approve in your browser, and paste the final redirect URL into T3 Code (**Finish sign-in**). Connectors added on `claude.ai` authenticate there instead.

## Claude in Chrome

Install [Claude in Chrome](https://code.claude.com/docs/en/chrome) on the host and sign in to the same direct Anthropic account. New sessions can use your signed-in browser. API keys, setup tokens, Bedrock, Vertex, WSL and some organizations don't support it.

If detection fails add `--chrome` to **Launch arguments**. To disable, replace it with `--no-chrome` and restart the session. **Agent browser access** only controls automatic enablement.

## OpenRouter and local routers

Create a separate Claude instance with its own config directory (e.g. `~/.claude_openrouter`, after running `/logout` if it had a cached Anthropic login) and set **Environment variables**:

| Variable               | Value                                    |
| ---------------------- | ---------------------------------------- |
| `ANTHROPIC_BASE_URL`   | `https://openrouter.ai/api`              |
| `ANTHROPIC_AUTH_TOKEN` | Your OpenRouter API key (mark Sensitive) |
| `ANTHROPIC_API_KEY`    | Explicitly empty                         |

Add unlisted OpenRouter models via **Add custom model** in the instance settings. See the [OpenRouter Claude Code guide](https://openrouter.ai/docs/cookbook/coding-agents/claude-code-integration) or [Claude Code Router](https://github.com/musistudio/claude-code-router) for local router setup.

**CLIProxyAPI**: To keep Claude's prompt cache working through a [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) hub:

1. Add `t3-code` to `upstream.claude.header-defaults.native-entrypoints` in the hub's config. Without it, the hub rewrites T3 Code's requests, and a thread can write most of its conversation to the cache again.
2. Then add `ENABLE_PROMPT_CACHING_1H=1` to the Claude instance's **Environment variables**. Without it, the cache lasts 5 minutes instead of 1 hour.
