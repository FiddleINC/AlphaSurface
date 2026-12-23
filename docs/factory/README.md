# The AI factory

The instructions for the scheduled Claude agents that maintain this repository, kept here for history and as a backup. [Issue 14](https://github.com/FiddleINC/AlphaSurface/issues/14) explains how a ticket moves between them.

**These files are copies.** The agents run from the owner's scheduled tasks in Claude, so editing a file here does not change the matching task. Change both together. One exception: the check-in reads step (3) of `scout.md` from `main`, so a change to it applies to check-ins as soon as it is merged.

| Agent | When (Brussels time) | Session | Does |
|---|---|---|---|
| [Scout](scout.md) | daily 08:47 | fresh each run | Triages and files issues, merges what passes |
| [Builder](builder.md) | daily 10:12 and 20:12 | fresh each run | Takes one ticket and opens a pull request |
| [Fixer](fixer.md) | daily 11:12 and 21:12 | fresh each run, on Sonnet | Fixes what the reviews found |
| [Inspector](inspector.md) | daily 11:42, 14:42, 18:42 and 21:42 | fresh each run | Reviews one pull request |
| [Check-in](check-in.md) | daily, every two hours from 10:52 to 22:52 | fresh each run, on Sonnet | Merges what passes |
| [Weekly report](weekly-report.md) | Friday 17:33 | the coordinating session | Reports progress to the owner |
| [CTO / Tech Lead](cto.md) | monthly, on the 1st, 08:44 | its own permanent session | Measures flow and cost, adjusts run times, proposes the rest to the owner |

**To restore an agent:** create a scheduled task in Claude with the file's text as its prompt and the schedule above, then add this repository on the task's own page. Without it a run can't reach GitHub, although Claude marks the run as succeeded. Give the scout the Gmail connector for urgent email.

The CTO needs a permanent session, because a fresh scheduled run can't read what other runs cost or change run times. It finds the other agents' runs in the [run log](https://github.com/FiddleINC/AlphaSurface/issues/69), where each run leaves one line.

**To use the factory in another repository:** give Claude [copy-to-another-repo.md](copy-to-another-repo.md) there.
