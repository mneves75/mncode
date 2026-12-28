# 1. Create the team

There are two bots: Mira, the one you talk to, and Quinn, for the daily review. Forge does not need to be a bot, because Mira calls a new builder for each change.

## With a prompt

This is the recommended way, because it creates both bots with the **Auto** permission from the start. Quinn's daily routine depends on it.

Open an ordinary thread of the project in **Full access**, because mncode only lets such a thread change bots. Even there, each change waits for your approval. Paste:

```
Create two bots in mncode from the pack at <PATH>/en.

1. Read bots/mira.md and bots/quinn.md in full.
2. Show what you will create in a table: name, handle, project and permission. Wait for my "yes".
3. Call bot_create once per bot, with the exact text of the file as rolePrompt.
   Handles "mira" and "quinn", defaultRuntimeMode "auto", assignedProjectIds with this
   project only and, after my "yes", approvedByUser true.
4. mncode will hold each creation until I approve it. Tell me you are waiting for me and
   do NOT end your turn: check with bot_list every 20 seconds, for up to 10 minutes.
   Do not call bot_create again for the same bot.
5. When both show up in bot_list, say what was saved.
```

After your "yes", approve each bot **while the agent is still working**:

1. Open **Settings → Control plane → Inbox**. The list does not update on its own: if it is empty, click **Refresh**.
2. Click **Review request** and check the name, the project and the permission. The role is cut off there. To read it in full, open the bot afterwards and click **Edit**.
3. Click **Approve & Execute**. Repeat for the second bot.

If the agent has already finished, the approval fails and no bot is created. Ask it to try again and approve right after.

## On screen

This needs no approval. Click the robot at the bottom of the sidebar (**Switch to Bot Mode**) and then **New Bot**. Fill it in like this, once for each:

| Field                    | Mira                          | Quinn                          |
| ------------------------ | ----------------------------- | ------------------------------ |
| **Name**                 | `Mira`                        | `Quinn`                        |
| **Handle**               | `mira`                        | `quinn`                        |
| **Role prompt**          | the text of `en/bots/mira.md` | the text of `en/bots/quinn.md` |
| **Default runtime mode** | **Approval required**         | **Approval required**          |
| **Assigned projects**    | your project                  | your project                   |

Click **Create Bot**. The bot's main conversation opens next. In Mira's, click **Permissions**, next to the model in the message box, and choose **Auto**. In a narrow window, the permission is under the button for more controls.

That changes only that conversation. The screen does not offer **Auto** as a bot's default, and without it Quinn's routine stops at the first approval. To change the default, paste this into an ordinary thread of the project, in **Full access**:

```
Change the default permission of the bot "quinn" to "auto". I approve this change.

1. Call bot_update once, with defaultRuntimeMode "auto" and approvedByUser true.
2. mncode will hold the change until I approve it on screen. Tell me you are waiting for me and
   do NOT end your turn: check with bot_list every 20 seconds, for up to 10 minutes.
   Do not call bot_update again.
3. When it changes, say what was saved.
```

Approve it in the inbox, as above, while the agent works.

## Why Auto

Whoever Mira calls never gets more permission than she has. In **Supervised** (**Approval required** on the bot screen), you would approve every command from the builder and the verifier. In **Full access**, nobody asks anything. In **Auto**, the provider itself approves the routine actions and asks about the risky ones. We tested it with Claude and Codex. Other providers may keep asking: check before you schedule the routine.

**Inherit environment default**, the option already selected on screen, means **Full access** today.
