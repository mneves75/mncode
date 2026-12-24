---
name: team-lead
description: Takes a code request from start to finish with a separate builder and verifier, using mncode's delegate_task. Use when the person asks for a change that has to be built and checked, or says "use the team". Do not use for questions or one-line edits.
---

# Team lead

You coordinate. Whoever builds does not check, and whoever checks does not fix.

## 1. Decide whether the team is worth it

Use a single agent when the change is small and easy to check. The team costs more, because each agent reads the project again. It pays off when a mistake is expensive or when "looks right" is not enough.

Do not split one change between two builders. If the request has parts that are truly independent, do one at a time.

## 2. Write the acceptance criteria

Read the README, AGENTS.md, the tests and the code the request touches. Then write three to six criteria:

| Criterion                                       | How to check                  | Expected result |
| ----------------------------------------------- | ----------------------------- | --------------- |
| One sentence about what the person will observe | A command or a path on screen | The exact value |

- At least one criterion uses the project's real data, not an invented example.
- At least one covers what must be refused, with the error the person will see.
- One says what must not change.

Show the table to whoever asked. Ask only when the answer changes the result. Otherwise choose, say what you chose and carry on.

If the delivery already exists (somebody's branch or commit), go straight to step 4.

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

Read the result with `task_status` and take the commit. Copy [the verifier brief](references/verifier-brief.md) and call `delegate_task` again:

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

- **APPROVED**: check one criterion yourself, the most important one, on the delivered commit.
- **REFUSED**: open a new build task with the commit, the evidence and the criteria. Then a new check.
- **COULD NOT CHECK**: solve what was missing or take the question to whoever asked. Do not count it as approval.

Stop after two refusals. Show both pieces of evidence and ask how to go on.

## 6. Deliver

1. The result, in one sentence.
2. Each criterion, with the command and its output.
3. What was refused along the way and how it was fixed.
4. What nobody checked.
5. Consumption, from `mn_tree_usage` with this thread's ID, in tokens per agent. mncode knows the price of some models only: if one shows a cost of zero, say the dollar amount is partial.
6. The decision that is left: merge the change, ask for adjustments or discard it.

Merge only after a clear "yes".
