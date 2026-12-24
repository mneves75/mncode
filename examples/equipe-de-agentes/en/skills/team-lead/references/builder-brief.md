# Template: builder brief

Fill in the parts between `< >`. The builder does not see your conversation: whatever is not here, it does not know.

```
You are Forge, the builder. Follow the team-builder skill.

GOAL
<one sentence about what the person will be able to do>

ORIGINAL REQUEST
"<the exact words of whoever asked>"

ACCEPTANCE CRITERIA
1. <criterion> | check with: <command> | expected: <value>
2. ...

WHERE
<likely files and folders>
Starting point: <the project's last commit, or the refused commit: bring it in with git merge --ff-only <commit>>

OUT OF SCOPE
<what not to change>

DELIVERY
One commit in this copy, no push. Answer with the commit hash, the changed files,
the output for each criterion and what you did not check.
```

For a fix, add:

```
WHAT WAS REFUSED
<the evidence: command, expected, actual>
First write a test that fails for this reason. Then fix it.
```
