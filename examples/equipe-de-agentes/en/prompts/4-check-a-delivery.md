# 4. Check a delivery that has already arrived

Use this when the change came from a colleague, another agent or yourself, and the tests already pass. This is where the team helps the most: it checks, fixes if needed and checks again, without you carrying messages.

> **Did the branch come from someone you do not know?** Checking it runs their code on your computer. First read what it changes, starting with `package.json`, scripts and dependencies. If you cannot trust it, check it on a separate computer that has none of your passwords.

To practice, create a branch in the example shop with the hidden bug. Replace `PATH` with the full path of the pack's folder:

```sh
git switch -c aurora10-coupon main &&
git apply "PATH/exemplo/entregas/com-erro.patch" &&
git commit -am "AURORA10 coupon" &&
git switch main
```

Open Mira's page. Under **Launch thread**, choose the project, paste the text and click the blue button. For practice, the branch is `aurora10-coupon` and the request is the coupon's:

```
Use the team. The branch <name> arrived finished, with its tests passing.

THE REQUEST IT SHOULD MEET
"<the exact words of the request>"

HOW FAR TO GO
Check it and, if needed, fix it and check again, without asking me at each step.
Stop at the approved commit and tell me whether to merge it into main. No push.
```

Want only the verdict? Change the last part:

```
HOW FAR TO GO
Only check. Do not fix anything. Say whether it is right and show how to repeat what failed.
```

## What to expect

In the example shop, with the branch that has the planted bug, it went like this:

| When | Who                 | What happened                                                                  |
| ---- | ------------------- | ------------------------------------------------------------------------------ |
| 0:00 | You                 | Ask whether it can be merged                                                   |
| 0:33 | Quinn               | Starts checking in a separate copy                                             |
| 0:55 | Quinn               | **Refuses**: order A-1041 comes to R$ 177.00, and the right total is R$ 187.00 |
| 1:21 | Forge               | Gets the evidence, writes a failing test and fixes it                          |
| 2:32 | Quinn, another task | Checks the fix from scratch                                                    |
| 3:16 | Quinn               | **Approves**                                                                   |
| 3:40 | Mira                | Shows the evidence and asks whether to merge                                   |

The branch's three tests passed the whole time. The mistake was in the test too.
