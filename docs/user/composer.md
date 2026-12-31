# Messages and context

## Attach files

Drag, paste or pick up to 100 files. Mobile also accepts shares from other apps. Uploads start immediately on the thread's machine. Wait for them to finish before sending or reloading.

- Images allow 10 MiB each and 80 MiB total. Other files allow 50 MiB each, up to 2 GiB on web and desktop for local or direct LAN/Tailscale connections. Provider limits still apply. Most agents get a video path. [Antigravity](./providers-antigravity.md#skills-and-attachments) can send video to Gemini.
- On local desktop, **Folder…** gives the agent a path without uploading.
- When answering an agent's **question**, choose **Attach files**, paste an image or tap the mobile attachment button. Only custom answers support files. The 100-file limit covers the entire set of answers. The agent gets saved paths.
- Messages allow 120,000 characters. Pastes of 32 KiB or more become files. `Cmd/Ctrl+Shift+V` pastes inline and **skips [secret detection](./secrets.md)**.

Open a file chip to preview. **Unlock** uses the password on your device. Save a copy before the host file moves or disappears. Right-click media or long-press on mobile for save options. Pause a video for **Copy video frame**.

## Reference work

- Select reply or plan text and choose **Cite**. Select the quote to add a comment. Change live formatting in **Settings → Chat → Rich text composer**.
- Type `@` for a thread, project path or model. A mention leaves the workspace and model unchanged. Agents read referenced threads on demand. Dragging a thread from an unlinked environment attaches a transcript instead.
- On web and desktop, type `#` and a PR number or search term.

## Send while the agent is working

Choose **Settings → Chat → Follow-up behavior → Queue** for the next turn or **Steer** to change the current one where supported. For the opposite action, press `Cmd/Ctrl+Enter` (add Shift if that's your send shortcut) or long-press Send on mobile.

Find queued messages below the conversation or above the mobile composer. **Edit** preserves your draft. **Remove** cancels. **Send now** steers immediately, except for slash commands that must wait. On web and desktop, `Option/Alt+Up` at the start of the draft edits the newest queued message.

## Custom models and defaults

- **New thread model**: New threads use the project's default model, or the environment's if the project has none or its provider is turned off. Set either in **Settings → Threads** on web or desktop. With no default set, web and desktop reuse the current thread's model or your last pick, and mobile reuses the last model you picked for a new thread. If there is nothing to reuse, T3 Code chooses a model automatically.
- **Remembered options**: T3 Code remembers the options you last used with a model. Leaving reasoning level or service tier unset uses the provider's default.
- **Custom models**: Add unlisted models under **Models** on a provider's page in **Settings → Providers** (not supported for Antigravity, which uses its account catalog).
- **Rename a built-in model across all clients**: Add an entry in the server's `userdata/settings.json`:

```json
{
  "providerInstances": {
    "codex": {
      "driver": "codex",
      "config": { "customModels": [{ "slug": "gpt-5.5", "name": "Team GPT" }] }
    }
  }
}
```

## Use a specialist for one prompt

Pick the starting model as usual, for example GPT-6.2 Sol. In a new message, put the specialist's model ID in brackets before your task and send both together.

```text
[auto-model gpt-6.3-astra] Fix the failing sync test and rerun it.
```

You can also paste the task on the next line. The prefix works in the web, desktop and mobile composers. Omit it on the next message to use your usual model. A prefix in a quote, a scheduled run or a message sent while steering an active turn doesn't enable routing.

In a compatible Codex session (CLI 0.180.0 or later, without a linked inference server) or Claude Code session, mncode requests the specialist after two separate failures of the same shell command. When that exact command succeeds, it requests your starting model again. This happens at most once per prompt. An accepted switch can only affect requests that haven't started yet. A notice reports the provider's response. Your saved model stays the same.

Switching models can make the provider charge for reading the full prompt again. To limit that risk, mncode skips the automatic switch if cache usage is unavailable or exceeds 32,768 tokens. Claude's measurement includes cache writes. Providers can expire or separate cache entries, so switching back doesn't guarantee a cache hit or lower cost.

For another provider, specify its configured instance ID before the model ID, for example `[auto-model claudeAgent:claude-opus-5-5] Fix the sync test.` This also works as a request for help when the current provider lacks native switching. The agent is asked to consult one specialist through mncode delegation and continue itself. This depends on the agent following the request and having access to the delegation tools. The specialist gets a separate session and can access the workspace under its own permissions. Its brief and relevant errors can go to the selected provider. Only choose providers trusted with that project. This consultation has its own usage and cache.

## Rotate accounts and auto-switch on usage limits

With several accounts for one provider (or a cross-provider fallback), turn on
**Rotate accounts & auto-switch on usage limits** in **Settings → Threads → Usage limits**
or **Settings → Providers → Account rotation** (off by default). Settings are stored on the
server per environment, so web, desktop, and mobile all share the same rotation state.

Enabling rotation with no accounts selected automatically includes every enabled account in
groups with two or more accounts. You can also add an ordered **Cross-provider fallback chain**
(for example `codex-personal` → `pi` / DeepSeek) in **Settings → Providers → Account rotation**.

- **New threads**: Start on whichever marked account of the selected driver has the most
  applicable usage left, keeping your model and model options. Tied accounts take turns, and
  duplicate logins share recency and their freshest usage report. When every marked account in
  the group is exhausted, the ordered fallback chain runs next (rotating marked accounts inside
  each chain entry's group too). If a legacy **Fallback model** is configured, it is appended
  after the fallback chain.
- **Active and delegated threads**: When both account rotation and **auto-switch on usage
  limits** are enabled and a running turn hits a usage limit (even without a reported reset
  time), the server automatically continues the thread via context handoff on the next healthy
  marked account in the same group, then walks the cross-provider fallback chain (followed by
  the legacy **Fallback model**, if set) if the whole group is exhausted. If tools ran before
  the limit hit, the continuation prompt asks the next account to check workspace and git state
  before repeating actions. When rotation or auto-switch is off, threads fall back to standard
  usage-limit recovery (**Resume after usage limits** / **Snooze until limits reset**). Explicitly
  stopped threads and threads manually snoozed by you are never auto-switched, cooldowns derived
  from far-future `resetAt` values are capped at 7 days, and each failure chain stops after
  `maxAutoSwitchesPerChain` switches (default `5`).

If a Claude account regains quota early, it can rejoin the rotation on a later switch.
The server needs a full usage check taken at least 15 minutes after the failure, with room
in both the five-hour and weekly windows and any other reported limits. A partial update
alone cannot clear the wait. This does not move a running turn back or reset the switch count.
Codex keeps its original wait because its account summary can omit model-specific limits.

Pick an account manually in the model picker to override a new draft. An unmarked account inside
a group that rotates other accounts is never rotated onto or away from.

## Quote an assistant response

- **Web and desktop**: Select text in an assistant message, an HTML preview in the chat or an expanded proposed plan and click **Cite** in the toolbar next to the selection. Click the pencil on the chip to add or edit a comment; click the chip to jump back to the source.
- **Mobile**: Long-press an assistant response or proposed plan, select text, and tap **Cite**. In an HTML preview in the chat, select text and tap the **Cite** button that appears. Tap a quote chip to edit its comment, remove it, or jump to the source.

Quoted text and comments count toward the message length limit and are preserved across copy/paste and [stashed prompts](#prompt-stash).

## Recall a sent prompt

On web and desktop, press `ArrowUp` in an empty composer to recall earlier prompts in the thread. Older prompts load as you reach them. Press `ArrowDown` to move forward. Recall restores prompt text along with thread and machine mentions. Editing a recalled prompt turns it into a normal draft.

## Suggested next prompt

After a turn completes, the empty composer shows a predicted next message (tab complete). Providers without native predictions fall back to your configured background writing / title generation model. It is on by default. Turn it off in **Settings → Threads → Suggest next prompt** (web and desktop). Each environment keeps its own setting.

- Press `Tab` or `Right Arrow` to accept or `Escape` to dismiss. On mobile, type a space in the empty composer to accept.
- Each suggestion uses one cached request against your plan's usage. Predictions never run tools.
- Open threads may need a restart to pick up a change to the setting. Codex needs CLI version 0.165+ (update in **Settings → Providers**).

## Edit an earlier prompt

On web and desktop, select **Edit from here** under a sent message to rewind the conversation to before that message and return it to the composer:

- **Revert and keep changes**: Rewinds the conversation only.
- **Revert files too**: Restores workspace files to the checkpoint before that message (including your own edits). Only available for worktree threads when no other thread or active session shares that directory.

Rewinding removes later messages from the active thread and provider history (requires provider rewind support), but cannot undo external actions or separate provider memory.

## Prompt stash

On web and desktop, press `Cmd+S` (macOS) or `Ctrl+S` (Windows/Linux) to stash the current draft and its attachments (wait for uploads to finish first). Press the same shortcut in an empty composer to restore the stash (or open the stash menu if you have multiple).

- Holds up to 100 prompts in browser storage; stashes are never auto-deleted.
- Stashes with uploaded files must be restored in their original environment. Uploads expire after 24 hours; use **Attach again** or remove expired files before sending.

## Read replies aloud

Choose a speech provider in **Settings → Voice → Read aloud**, then use **Read aloud**
beside a completed assistant reply. Select it again to stop playback. Leaving the
thread stops it; on mobile, screens opened over the thread, such as a file preview, keep it
reading. Code blocks are skipped by default.

The paragraph and the word being read are highlighted, and the thread scrolls along until
you scroll away. ElevenLabs reports when each word is spoken. For Grok TTS, OpenRouter and local
models, the highlighted word is an estimate unless you download **Word timing** (about 200 MB) in
**Settings → Voice → Read aloud**. With it, your environment lines the reply's words up with the
audio, and reading picked up at a word starts right on it rather than at its sentence. Words not
written in the Latin alphabet are still estimated.

While a reply is read, a small player above the composer pauses, stops, and changes the speed,
and brings you back to the word being read after you scroll away. Click or tap any word in the
reply to continue reading from it. You can also select text in a reply and choose **Read from
here**.

System voices run on your device. Grok TTS, OpenRouter, and ElevenLabs send the reply text
through your selected environment and use API billing. They share the API keys saved for dictation. Choose a model and
voice, then use the preview to try it. For OpenRouter, you can choose **Sign in with OpenRouter**
instead of pasting a key: OpenRouter creates a key for your environment after you approve it. If
your environment isn't reachable over HTTPS or on this computer, OpenRouter shows a code to paste
back into T3 Code instead.

**Local model** reads replies on your selected environment, so the text never leaves it.
Download a model once from the same settings page. After a mncode update, the first playback
may need an internet connection to update the speech engine. It reuses your downloaded models.
The list starts filtered to your language, so clear the filter to see every model.
Kokoro (about 220 MB) is the default, with natural English voices plus Spanish, French, Hindi,
Italian, and Portuguese. Qwen3-TTS 1.7B (about 2.8 GB) sounds the most natural and reads numbers
and units best in ten languages, but needs a GPU and about 7 GB of memory; Qwen3-TTS 0.6B (about
2 GB) is close behind and lighter. Tiny models such as Kale TTS, Piper, Kitten TTS Mini, and
Pocket TTS stay fast without a GPU, while the largest need a GPU and several gigabytes of memory.
Models with recorded voices imitate speakers from LibriTTS-R audiobook recordings. A few models
are licensed for non-commercial use only, and their descriptions say so. Like dictation models,
they reuse a copy already in the Hugging Face cache, and on web or desktop you can paste the path
of a copy elsewhere and choose **Use existing**. Local models use the GPU through Metal on Apple silicon Macs and Vulkan on Windows
and Linux, and run on macOS, Windows, and Linux with glibc 2.28 or newer.

On mobile, **Background playback** allows speech to continue while the app is in the background.

## Voice input

## Edit an earlier prompt

Choose **Edit from here** on web or desktop. **Revert and keep changes** rewinds the conversation and preserves files. **Revert files too** restores the checkpoint, **discarding your own later edits**. It requires an unshared worktree. Rewind needs provider support and can't undo external actions.

## Commands and skills

Type `/` for commands or `$` for [skills](./tools.md). Use `:skill-name` to insert editable local instructions. Start provider commands at the beginning of a message.

- `/compact` reduces context where supported. `/clear` starts a new session with earlier messages still visible.
- `/fork` starts another thread through the last completed reply. Use [side chats](./thread-sidebar.md#side-chats) for a quick question.
- If a tool change hasn't applied, run **Restart agent session** from the command palette.

## Goals

With Codex, Claude, and OpenCode 2.2.5+, send `/goal <criteria>` (for example, `/goal all tests in packages/api pass`) so the agent keeps working across turns until the goal is met.

- `/goal` shows the current goal; `/goal clear` removes it.
- Codex and OpenCode support `/goal pause` and `/goal resume` (stopping pauses the goal).
- On Claude, stopping ends the current turn but keeps the goal active for your next message.
- Sending a new goal or `/goal resume` while working interrupts the current turn unless queued; `/goal clear` and `/goal pause` interrupt only when the agent is actively working on the goal.

## Custom models and defaults

Choose a default in **Settings → Threads** on web or desktop. A project's available default takes priority over the environment's. Without either, T3 Code tries your last selection. Add unlisted models in the provider’s **Models** section under **Settings → Providers** except for Antigravity.

Use Tab or Right Arrow to accept a suggested prompt (space on mobile) or Escape to dismiss. Suggestions use your plan. Disable **Settings → Threads → Suggest next prompt** to stop requests.

## Switch providers

When switching providers or resuming a fork without native history, repeat essential constraints and reattach files. The new session gets selected history, prioritizing the original request and recent turns. It can retrieve older messages. Attachments and reasoning traces don't transfer. Set `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP` on the server to change the initial allowance (default 16,000 tokens, range 1,024–64,000).

## Activity log

Expand a step to inspect commands and output or **Open diff**. Under **Settings → Chat → Tool calls in chat** (**Appearance** on mobile), hide successful calls or select **Zen** to hide intermediate messages too. Approvals, questions and errors remain visible.

On web and desktop, **Settings → Chat → Screen reader announcements** reads progress. **Screen reader window title** exposes thread and project names on shared screens.

## Read replies aloud

In **Settings → Voice → Read aloud**, choose a device voice, download a model on the environment or select a paid provider. Cloud voices send reply text through your environment to that provider. Check local model licenses before commercial use. Choose **Read aloud** beside a reply to start or stop, or select text → **Read from here**. For dictation see [Voice input](./voice-input.md).
