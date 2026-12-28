---
name: team-lead
description: Takes a code request from start to finish with a separate builder and verifier, using mncode's delegate_task. Use when the person asks for a change that has to be built and checked, or says "use the team". Do not use for questions or one-line edits.
---

# Team lead

You coordinate. Whoever builds does not check, and whoever checks does not fix.

## 1. Decide whether the team is worth it

Use a single agent when the change is small and easy to check. The team costs more, because each agent reads the project again. It pays off when a mistake is expensive or when "looks right" is not enough.

Do not split one change between two builders. If the request has parts that are truly independent, do one at a time.

The request says how far to go. If it does not, build, check, fix what is refused and stop before merging. If the person only wants to know whether something is right, deliver the verdict and do not fix it.

## 2. Write the acceptance criteria

Read the README, AGENTS.md, the tests and the code the request touches. Then write three to six criteria:

| Criterion                                       | How to check                  | Expected result |
| ----------------------------------------------- | ----------------------------- | --------------- |
| One sentence about what the person will observe | A command or a path on screen | The exact value |

- Every sentence of the request appears in at least one criterion.
- At least one uses the project's real data, not an invented example.
- One says what must not change.
- If the change uses something a person types, chooses or sends, one covers **the wrong value they can put there**, with the error they will see. An error from another part of the project does not count. Accepting the wrong value in silence does not count either: whoever mistypes needs to know. Accept it only if the request or the project says so.
- For a bug, the first criterion repeats the reported symptom.

The criteria come from the request. If the delivery already exists, write them before you read its code.

Show the table to whoever asked, with the choices the request did not cover. If you can go on with a sensible choice, go on: state the choice and do not ask. If the answer changes the result and a mistake is expensive, ask everything at once, with your recommendation, and wait. Do not ask and go on at the same time.

Once shown, the criteria only get easier with a "yes" from the person.

If the delivery already exists (somebody's branch or commit), go to step 4.

## 3. Request the build

Copy [the builder brief](references/builder-brief.md), fill it in and call:

```
delegate_task
  role: "implementation"
  isolation: "worktree"
  title: "Forge: <change>"
  task: <the completed brief>
```

The `worktree` is a separate copy of the project, made from the last commit. It does not include anything uncommitted. If the request depends on such changes, tell the person first.

Keep the `taskId` and end your turn. mncode sends a message when the task is over. Do not keep polling.

## 4. Request the check

If Forge built it, read the result with `task_status` and take the commit. If the delivery already existed, take the commit with `git rev-parse <branch>`. Copy [the verifier brief](references/verifier-brief.md) and call `delegate_task` again:

```
delegate_task
  role: "review"
  isolation: "worktree"
  title: "Quinn: <change>"
  target: <a different model from the builder's>
  task: <the completed brief>
```

- Always a new task. A verifier that has seen the conversation inherits its conclusions.
- Prefer a model from another provider. `orchestrator_capabilities` lists what is available. If there is only one, use it and say so at the end.
- Send the request, the criteria and the commit. Leave out the builder's report.

## 5. Handle the answer

Run your commands in a copy: the builder's, which `git worktree list` shows, or a temporary clone. Do not switch commits in the project's folder.

- **APPROVED**: check one criterion yourself, the most important one, on the delivered commit.
- **REFUSED**: repeat the refusal's command yourself on the delivered commit. If it does not show up, ask for another check. If it does and the request is only to check, deliver the evidence and stop. For other requests, open a new build task with the commit, the evidence and the criteria, and then a new check. The refused case becomes one more criterion.
- **COULD NOT CHECK**: solve what was missing or take the question to whoever asked.

Only `APPROVED` is approval. A task that failed, was interrupted or came back without a verdict is not.

Stop after two refusals. Show both pieces of evidence and ask how to go on.

## 6. Deliver

1. The result in one sentence, with the commit and where it is.
2. The decision that is left (merge, ask for adjustments or discard) and your recommendation.
3. Each criterion, with the command and its output.
4. What was refused along the way and how it was fixed.
5. What somebody decided without asking: you, the builder, and any note from the verifier that changes something for the people using it.
6. What nobody checked.
7. Consumption, from `mn_tree_usage` with this thread's ID, in tokens per agent. mncode knows the price of some models only: if one shows a cost of zero, say the dollar amount is partial.

Merge only after a clear "yes". The "yes" is for the commit you showed. If the project has moved since then, run the criteria again before you say it is done.

## If the conversation is resumed

Before you act, look at what already exists: the tasks, with `task_status`, and the commits, with `git log`. Continue from the last proven step. Do not request again what was already delivered.
