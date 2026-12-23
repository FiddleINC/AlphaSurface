# The AI factory

The instructions for the scheduled Claude agents that maintain this repository, kept here for history and as a backup. [Issue 14](https://github.com/FiddleINC/AlphaSurface/issues/14) explains how a ticket moves between them.

**These files are copies.** The agents run from the owner's scheduled tasks in Claude, so editing a file here changes nothing until the owner updates the matching task. Change both together.

| Agent | When (Brussels time) | Session | Does |
|---|---|---|---|
| [Scout](scout.md) | daily 08:47 | fresh each run | Triages and files issues, merges what passes |
| [Builder](builder.md) | daily 10:12 and 20:12 | fresh each run | Takes one ticket and opens a pull request |
| [Fixer](fixer.md) | daily 11:12 and 21:12 | fresh each run, on Sonnet | Fixes what the reviews found |
| [Inspector](inspector.md) | daily 11:42 and 21:42 | fresh each run | Reviews one pull request |
| [Check-in](check-in.md) | daily, every two hours from 10:52 to 22:52 | fresh each run, on Sonnet | Merges what passes and starts the next agent |
| [Weekly report](weekly-report.md) | Friday 17:33 | the coordinating session | Reports progress to the owner |

**To restore an agent:** create a scheduled task in Claude with the file's text as its prompt and the schedule above, then add this repository on the task's own page. Without it a run can't reach GitHub, although Claude marks the run as succeeded. In `scout.md` and `check-in.md`, replace the `{{..._ID}}` placeholders with the task ids of the other agents, and give the scout the Gmail connector for urgent email.
