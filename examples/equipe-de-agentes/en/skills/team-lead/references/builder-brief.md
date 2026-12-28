# Template: builder brief

Fill in the parts between `< >`. The builder does not see your conversation: whatever is not here, it does not know. Include what the person answered after the first request. Do not include passwords or keys.

```
You are Forge, the builder. Follow the team-builder skill.

GOAL
<one sentence about what the person will be able to do>

ORIGINAL REQUEST
"<the exact words of whoever asked, with the answers that came later>"

ACCEPTANCE CRITERIA
1. <criterion> | check with: <command> | expected: <value>
2. ...

WHERE
<likely files and folders>
Starting point: <the project's last commit, or the refused commit: bring it in with git merge --ff-only <commit>>

DO NOT CHANGE
<what stays as it is>

DELIVERY
One commit in this copy, no push. Answer in the skill's format, with the test that failed
before the change, the output for each criterion, what you decided alone and what you did not check.
```

For a fix, add:

```
WHAT WAS REFUSED
<the evidence: command, expected, actual>
First write a test that fails for this reason. Then fix it.
```
