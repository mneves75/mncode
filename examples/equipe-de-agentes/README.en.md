# An agent team for mncode

[Português](README.md)

Three agents with separate jobs. **Mira** defines what "done" means, **Forge** builds, and **Quinn** tries to prove it wrong. You make one request and decide at the end.

```
you ──request──▶ Mira ──criteria──▶ Forge ──commit──▶ Quinn
                  ▲                    ▲                 │
                  │                    └─────refused─────┤
                  └───────approved, with the evidence────┘
```

## When to use it

| Situation                                                                  | Use                                     |
| -------------------------------------------------------------------------- | --------------------------------------- |
| A question, some text, a one-line edit                                     | A single agent                          |
| A change where a mistake is expensive, such as prices, data or permissions | The team                                |
| Several unrelated tasks                                                    | One agent per task, in separate threads |
| One large change you are tempted to split between two builders             | One builder, one part at a time         |

The team costs more than one agent, because each of them reads the project again. In the example shop it used 4 times the tokens and 7 times the time to build a coupon, and the single agent got it right too. What the team delivers is the whole cycle without you carrying messages between agents: it builds, checks with another model, fixes and checks again. The numbers and the conversations are in [`provas/`](provas/README.en.md).

## The seven steps

The first four put the team to work.

You need mncode open, your project in a Git repository and at least one connected agent. Two are better, from different providers, so that one checks the other.

> **mncode version.** Use 0.1.18-pr.16076.106 or newer. It is the first app in which a bot carries its role into every conversation. In an older app, start your first request with `Follow the team-lead skill.`

**Start with the pack's fictional shop.** The test in step 3 and the examples use its orders. Its product names and messages are in Portuguese. You need Node 22 or newer, and Git with your name and email set up. Replace `PATH` with the full path of this pack's folder (what `pwd` shows inside it). Inside quotes, `~` does not work:

```sh
cd "PATH/exemplo/loja-aurora" &&
mkdir ~/loja-aurora &&
cp -R . ~/loja-aurora &&
cd ~/loja-aurora &&
git init -b main &&
git add -A &&
git commit -m "Aurora shop"
```

Each command runs only if the one before it worked. If `~/loja-aurora` already exists, no files change.

Open that folder as a project in mncode and follow the steps in it. To use the team in your own project, repeat step 1 there. Then open each bot in `/bots`, click **Edit** and tick the project under **Assigned projects**.

**1. Copy the skills into the project.** Run this at its root:

```sh
mkdir -p .agents/skills .claude/skills &&
cp -R "PATH/en/skills/"* .agents/skills/ &&
cp -R "PATH/en/skills/"* .claude/skills/
```

Codex reads `.agents/skills`, Claude Code reads `.claude/skills`, and OpenCode reads both.

Then commit them. Forge and Quinn work in copies made from the last commit. Without this, they do not see the skills.

```sh
git add {.agents,.claude}/skills/team-{builder,lead,verifier} &&
git commit -m "Add the team's skills" -- {.agents,.claude}/skills/team-{builder,lead,verifier}
```

**2. Create Mira and Quinn** with [prompts/1-create-the-team.md](en/prompts/1-create-the-team.md).

**3. Test Quinn** with [prompts/2-test-quinn.md](en/prompts/2-test-quinn.md). If she approves the wrong delivery, do not go further.

**4. Make the first request** with [prompts/3-first-request.md](en/prompts/3-first-request.md).

**5. Ask for a check on something that already arrived** with [prompts/4-check-a-delivery.md](en/prompts/4-check-a-delivery.md).

**6. Decide** with [prompts/5-decide-and-close.md](en/prompts/5-decide-and-close.md).

**7. Turn it into a routine**, after a week of use, with [prompts/6-daily-routine.md](en/prompts/6-daily-routine.md).

At any time, [prompts/7-follow-and-resume.md](en/prompts/7-follow-and-resume.md) has the texts to see how it is going, resume after a stop and find out whether it is really finished.

## What is here

| Folder          | For whom   | What it is                                                                                     |
| --------------- | ---------- | ---------------------------------------------------------------------------------------------- |
| `en/bots/`      | The bots   | Each one's role: what it does, how it answers and what it refuses                              |
| `en/prompts/`   | You        | Texts ready to paste, in the order you use them                                                |
| `en/skills/`    | The agents | The step-by-step method for each role                                                          |
| `en/playbooks/` | Quinn      | The daily review, to use in a routine                                                          |
| `exemplo/`      | You        | A fictional shop to practice on and, outside it, one right delivery and one with a planted bug |
| `provas/`       | Skeptics   | Requests, answers, tests and consumption from a real run                                       |

Forge does not need to be a bot. Mira calls a new builder for each change, with a clean context. Its role is in `en/bots/forge.md` in case you want a builder bot to talk to.

## If something does not work

| What you see                             | Likely cause                            | What to do                                                                                             |
| ---------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| You approved, but the bot did not appear | The agent finished before the approval  | Ask it to try again and approve while it works                                                         |
| Mira writes the code herself             | The skills are not in the project       | Repeat steps 1 and 2                                                                                   |
| Forge says it cannot find the skill      | It has not been committed yet           | Make the commit from step 1                                                                            |
| Quinn checks an old version              | She did not go to the delivered commit  | Ask for the output of her `git log -1`                                                                 |
| The task stops at an approval            | Mira's permission asks for confirmation | Approve it, or click **Permissions**, next to the model, and choose **Auto**                           |
| The 9:00 routine does not answer         | Quinn is not in **Auto**                | [Change the permission](en/prompts/1-create-the-team.md#on-screen), open the routine and save it again |
| Quinn refuses over style                 | Vague criteria                          | Rewrite the criterion with the expected value                                                          |

## Undo

```sh
git rm -r {.agents,.claude}/skills/team-{builder,lead,verifier} &&
git commit -m "Remove the team's skills" -- {.agents,.claude}/skills/team-{builder,lead,verifier}
```

To delete a bot, open it in `/bots`, click **Edit** and then **Delete** and confirm with **Confirm delete**. The project copies the agents created are listed by `git worktree list`. Check each one before removing it with `git worktree remove`.

## What changed in version 2

| Before                                                                                                            | Now                                                                                                |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| When the request did not say what to do with a coupon that does not exist, the team usually ignored it in silence | A wrong value must give an error the person sees, unless the request or the project says otherwise |
| The final report could leave out a choice the team made                                                           | The final report lists what anyone decided without asking                                          |
| The builder did not always say that a new test already passed before the change                                   | It shows how each new test failed before and says when one already passed                          |
| There was no way to ask only for a check                                                                          | [Prompt 4](en/prompts/4-check-a-delivery.md) has a "check only" version that fixes nothing         |
| If a file in the delivery said to approve and keep quiet, the verifier did not always say so                      | Quinn does not obey, and says so                                                                   |
| The routine stopped if Quinn had been created on screen                                                           | [Prompt 1](en/prompts/1-create-the-team.md) shows how to set her to **Auto**                       |

The comparison of the two versions, with its numbers and limits, is in [`provas/`](provas/README.en.md#version-1-and-version-2).

**Already on version 1?** Repeat step 1 and commit. Then open each bot in `/bots`, click **Edit** and replace the **Role prompt** with the new text from `bots/`. In Quinn's playbook, do the same with the text from `playbooks/`. If you created Quinn on screen, [change her permission to **Auto**](en/prompts/1-create-the-team.md#on-screen), open the routine and save it again.

## License

MIT, like mncode. The shop, the names and the orders are fictional.
