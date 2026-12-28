# 3. Make the first request

Click the robot at the bottom of the sidebar, then Mira. If her conversation has not opened, click **Start main conversation**. It opens with the default model of the first connected agent: check it in the message box and change it if you want. In the example project, send:

```
Use the team.

REQUEST
I want an AURORA10 coupon, 10% off the order.
Gift cards and shipping are not discounted.

DONE WHEN
Order A-1041 with the coupon comes to the right amount.
Whoever types a coupon that does not exist sees an error.

DO NOT CHANGE
The total of an order without a coupon.

HOW FAR TO GO
Build, check and fix without asking me at each step.
Stop at the approved commit and tell me whether to merge it. No push.
```

## In your project

```
Use the team.

REQUEST
<what you want, in one or two sentences>

DONE WHEN
<what a person will observe, with a real example>
<what must give an error>

DO NOT CHANGE
<what has to stay the same>

HOW FAR TO GO
Build, check and fix without asking me at each step.
Stop at the approved commit and tell me whether to merge it. No push.
```

Each part prevents a problem:

| Part              | What happens without it                                        |
| ----------------- | -------------------------------------------------------------- |
| **DONE WHEN**     | The team decides alone what to do with a wrong value           |
| **DO NOT CHANGE** | A correct change can break something else                      |
| **HOW FAR TO GO** | It stops short of what you wanted, and you have to answer "ok" |

You do not need to say how to do it. If you do not know how to fill in a part, delete it: Mira chooses and tells you what she chose.

## While she works

Mira shows the acceptance criteria and goes on. Read that table: it decides what "done" means. If something is wrong, send the correction right away, because it costs more later. When the turn ends, the table moves inside **Worked for…**.

You can move to another thread. Mira calls Forge, is woken when he finishes, calls Quinn and comes back with the result. To see the whole conversation, click **Open thread**: on the bot's page, notices pile up at the top and squeeze the conversation.
