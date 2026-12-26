# 5. Decide and close

All in the same thread where **Mira** brought the result.

**Before you accept**

```
Show the worst case the check tested, with its exact output.
What did nobody check?
How much did this change cost, adding up all the agents?
```

**Accept**

```
I accept. Merge the approved commit into main, run the tests again and show the output.
Do not push.
```

**Ask for an adjustment**

```
<What is missing> is missing. Add it to the criteria and do one more round.
```

**Discard**

```
Discard this change. Say which copies of the project and branches it created,
with the command to remove each one. Do not remove anything yet.
```

**Teach something that should always apply**

Paste it into an ordinary thread of the project. In `AGENTS.md`, the rule reaches all three agents:

```
Add this rule to the project's AGENTS.md: <the rule, in one sentence>.
Show the diff and make one commit with only that.
```

The bot also has its own memory, in the **Memory** tab. It reaches that bot only, not Forge or Quinn, and the bot can write to it only in **Full access**.
