# 1. Create the team

There are two bots: Mira, the one you talk to, and Quinn, for the daily review. Forge does not need to be a bot, because Mira calls a new builder for each change.

## With a prompt

This is the only way that creates the bots with the **Auto** permission from the start. Paste it into an ordinary thread of the project:

```
Create two bots in mncode from the pack at <PATH>/en.

1. Read bots/mira.md and bots/quinn.md in full.
2. Show what you will create in a table: name, handle, project and permission. Wait for my "yes".
3. Call bot_create once per bot, with the exact text of the file as rolePrompt.
   Handles "mira" and "quinn", permission "auto", this project only.
4. mncode will hold each creation until I approve it. Tell me you are waiting for me and
   do NOT end your turn: check with bot_list every 20 seconds, for up to 10 minutes.
   Do not call bot_create again for the same bot.
5. When both show up in bot_list, say what was saved.
```

After your "yes", approve each bot **while the agent is still working**:

1. Open **Settings → Control plane → Inbox**.
2. Click **Review request** and check the name, the project and the permission. The role is cut off there. To read it in full, open the bot afterwards and click **Edit**.
3. Click **Approve & Execute**. Repeat for the second bot.

If the agent has already finished, the approval fails and no bot is created. Ask it to try again and approve right after.

## On screen

This needs no approval. Click the robot at the bottom of the sidebar (**Switch to Bot Mode**) and then **New Bot**. Fill it in like this, once for each:

| Field                    | Mira                       | Quinn                       |
| ------------------------ | -------------------------- | --------------------------- |
| **Name**                 | `Mira`                     | `Quinn`                     |
| **Handle**               | `mira`                     | `quinn`                     |
| **Role prompt**          | the text of `bots/mira.md` | the text of `bots/quinn.md` |
| **Default runtime mode** | **Approval required**      | **Approval required**       |
| **Assigned projects**    | your project               | your project                |

Click **Create Bot**. Then open Mira's main conversation and click the model name in the message box. The permission is at the bottom of that menu: switch it to **Auto**, the shield icon with a check mark.

## Why Auto

Whoever Mira calls never gets more permission than she has. In **Supervised** (**Approval required** on the bot screen), you would approve every command from the builder and the verifier. In **Full access**, nobody asks anything. In **Auto**, the provider itself approves the routine actions and asks about the risky ones.

**Inherit environment default**, the option already selected on screen, means **Full access** today.
