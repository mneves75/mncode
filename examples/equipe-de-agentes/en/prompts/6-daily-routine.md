# 6. Turn it into a routine

Do this only after a week of manual use. A routine repeats what works, and what does not.

> **First: Quinn has to be in Auto.** If you created her on screen, she is in **Approval required**, and the 9:00 routine would sit waiting for your approval. [Prompt 1](1-create-the-team.md) shows how to change it. A routine that already exists keeps the old permission until you open it and save it again. Saving also puts its model back to the default: check it afterwards.

Use the screen, because a bot in **Auto** is not allowed to create its own routine. Click the robot at the bottom of the sidebar, then **Quinn**.

**1. Save the playbook.** In the **Playbooks** tab, click **New playbook**:

| Field                     | Value                                                                     |
| ------------------------- | ------------------------------------------------------------------------- |
| **Playbook title**        | `Daily review`                                                            |
| **slug-name**             | `daily-review`                                                            |
| **Markdown instructions** | delete what is there and paste the text of `en/playbooks/daily-review.md` |

**2. Create the routine.** In the **Routines** tab, click **New routine**:

| Field             | Value                                                     |
| ----------------- | --------------------------------------------------------- |
| **Routine title** | `Daily review`                                            |
| **Project**       | your project                                              |
| **Trigger**       | **Fixed time**, `09:00`, Monday to Friday                 |
| **Delivery mode** | **Alongside** (opens a separate thread)                   |
| **Playbook**      | **Daily review**                                          |
| **Prompt**        | `Do this project's daily review, following the playbook.` |

**3. Test it before waiting until tomorrow.** Click **Run test**. The answer arrives in a thread called "Daily review". On a day with no commits she answers only `NO_REPLY`, and mncode notifies nobody.

The routine runs with the default model of the first connected agent, which may be the same one that builds. To change it, open **Settings → Scheduled tasks**, open the task's menu, click **Edit** and change the model.

To pause it, use the routine's switch. To delete it, use the bin next to it.

The computer has to be on, with mncode open, at the scheduled time.
