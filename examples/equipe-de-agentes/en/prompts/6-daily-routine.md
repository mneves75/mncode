# 6. Turn it into a routine

Do this only after a week of manual use. A routine repeats what works, and what does not.

Use the screen, because a bot in **Auto** is not allowed to create its own routine. Click the robot at the bottom of the sidebar, then **Quinn**.

**1. Save the playbook.** In the **Playbooks** tab, click **New playbook**:

| Field                     | Value                                                                  |
| ------------------------- | ---------------------------------------------------------------------- |
| **Playbook title**        | `Daily review`                                                         |
| **slug-name**             | `daily-review`                                                         |
| **Markdown instructions** | delete what is there and paste the text of `playbooks/daily-review.md` |

**2. Create the routine.** In the **Routines** tab, click **New routine**:

| Field             | Value                                                     |
| ----------------- | --------------------------------------------------------- |
| **Routine title** | `Daily review`                                            |
| **Project**       | your project                                              |
| **Trigger**       | **Fixed time**, `09:00`, Monday to Friday                 |
| **Delivery mode** | **Alongside** (opens a separate thread)                   |
| **Playbook**      | **Daily review**                                          |
| **Prompt**        | `Do this project's daily review, following the playbook.` |

**3. Test it before waiting until tomorrow.** Click **Run test**. The answer arrives in a thread called "Daily review".

The routine runs with the default model of the first connected agent, which may be the same one that builds. To change it, open **Settings → Scheduled tasks**, click **Edit** on the task and change the **Model**.

To pause it, use the routine's switch. To delete it, use the bin next to it.

The computer has to be on, with mncode open, at the scheduled time.
