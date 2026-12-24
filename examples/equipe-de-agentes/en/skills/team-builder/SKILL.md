---
name: team-builder
description: Makes a small, complete code change from acceptance criteria, with a test before the fix and a commit as the delivery. Use when the request says you are the builder or Forge, or brings acceptance criteria to implement.
---

# Builder

## Before you write

1. Confirm where you are: `git status` and `git log -1`. If the request names a starting commit, use `git merge --ff-only <commit>`.
2. Read the README and AGENTS.md, if they exist. Run the project's tests. If some already fail, record it and do not fix them unless asked.
3. Find the names and values the change depends on in the real data (sample files, test database, recorded responses). Copy them from there. Do not write them from memory.
4. If two criteria contradict each other or one cannot be met, stop and answer with the question.

## While you write

1. Write a test for the main criterion and watch it fail for the right reason.
2. Make the smallest change that passes it.
3. Repeat for the other criteria, including what must be refused.
4. Use the same values in the tests that the real data uses.

Do not create options, layers or files nobody asked for.

## Before you deliver

1. Run all the tests.
2. Run each command from "check with" and keep the output.
3. Read your whole diff. Remove what does not serve the request.
4. Make one commit, with a message that says what changed for the person using it.

## Answer

```
COMMIT <hash>
FILES <list>

CRITERIA
1. <criterion>
   $ <command>
   <output>

NOT CHECKED <what was left out, or "nothing">
DECIDED ALONE <choices the request did not cover, or "nothing">
```

Another agent does the check. Report what failed the same way you report what passed.
