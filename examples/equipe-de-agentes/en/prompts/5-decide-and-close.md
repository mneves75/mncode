# 5. Decide and close

All in the same thread where **Mira** brought the result.

**Before you accept**

```
Show the worst case the check tested, with its exact output.
What did somebody decide without asking me?
What did nobody check?
```

**Accept**

```
I accept. Merge the approved commit into main, run the tests and the criteria again and show the output.
Say how to undo it. Do not push.
```

**Ask for an adjustment**

```
<What is missing> is missing. Add it to the criteria and do one more round.
Everything else still stands.
```

**Discard**

```
Discard this change. Say which copies of the project and branches it created,
with the command to remove each one. Do not remove anything yet.
```

**Keep a mistake from coming back**

Paste it into an ordinary thread of the project. A test warns you by itself. A written rule depends on somebody reading it:

```
This mistake happened again: <what happened, in one sentence>.
If a test can prevent it, write the test and show it failing with the mistake put back.
If not, add a one-sentence rule to AGENTS.md.
Show the diff and make one commit with only that.
```

In `AGENTS.md`, the rule reaches all three agents. The bot also has its own memory, in the **Memory** tab. It reaches that bot only, not Forge or Quinn, and the bot can write to it only in **Full access**.
