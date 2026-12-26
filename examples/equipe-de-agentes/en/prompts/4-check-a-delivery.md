# 4. Check a delivery that has already arrived

Use this when the change came from a colleague, another agent or yourself, and the tests already pass. This is where the team helps the most: it checks, fixes if needed and checks again, without you carrying messages.

To practice, create a branch in the example shop with the hidden bug. Replace `PATH` with the pack's folder:

```sh
git switch -c aurora10-coupon
git apply PATH/exemplo/entregas/com-erro.patch
git commit -am "AURORA10 coupon"
git switch main
```

Open Mira's page. Under **Launch thread**, choose the project, paste the text and click the blue button. For practice, the branch is `aurora10-coupon` and the request is the coupon's:

```
The branch <name> arrived finished, with its tests passing.
The request was: "<the exact words of the request>"
Can I merge it into main? Use the team to check it and, if needed, fix it.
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
