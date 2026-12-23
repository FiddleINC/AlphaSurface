# The AI factory

The instructions for the scheduled Claude agents that maintain this repository, kept here for history and as a backup. [Issue 14](https://github.com/FiddleINC/AlphaSurface/issues/14) explains how a ticket moves between them.

**These files are copies.** The agents run from the owner's scheduled tasks in Claude, so editing a file here changes nothing until the owner updates the matching task. Change both together.

| Agent | When (Brussels time) | Session | Does |
|---|---|---|---|
| [Scout](scout.md) | daily 08:47 | fresh each run | Triages and files issues, merges what passes |
| [Builder](builder.md) | daily 10:12 and 20:12 | fresh each run | Takes one ticket and opens a pull request |
| [Fixer](fixer.md) | daily 11:12 and 21:12 | fresh each run, on Sonnet | Fixes what the reviews found |
| [Inspector](inspector.md) | daily 11:42 and 21:42 | fresh each run | Reviews one pull request |
| [Weekly report](weekly-report.md) | Friday 17:33 | the coordinating session | Reports progress to the owner |

The coordinating session also schedules its own short-lived check-ins while work is moving. They change every time, so they are not copied here.

**To restore an agent:** create a scheduled task in Claude with the file's text as its prompt and the schedule above, in an environment that has this repository. In `scout.md`, replace the `{{..._ID}}` placeholders with the task ids of the other agents, and give the task the Gmail connector for urgent email.
