# Devpost submission draft: Change Evidence

Category: **Apps for Specialized Industries** (regulated teams: finance, healthcare, anything audited under SOX, ISO 27001 or SOC 2)

Bonus prize entered: **Best app with Atlassian MCP** (the Devpost form takes one bonus prize per project). Submitted on 3 Dec 2026: https://devpost.com/software/change-evidence-q7s12h

**Video:** https://youtu.be/3v1hERUqPAk

---

## Tagline

Know which changes will fail an audit while there is still time to fix them.

## Inspiration

I run production infrastructure for a living. Twice a year an auditor picks thirty changes at random and asks the same five questions about each: who approved it, was that person independent, was it tested, when did it go live, and did approval come first. The answers exist, but they are scattered across the Jira history, the approval panel, the pipeline and somebody's memory. Collecting them takes days, and it happens months after the change, when nothing can be fixed any more.

The worst finding is always the same one: a change that went live before it was approved, or was approved by the person who made it. Nobody intended it, and nobody noticed at the time.

## What it does

Change Evidence checks every change in a Jira project against ten controls, as the work happens:

- Was it approved, and by enough people?
- Is the approver someone other than the person who raised or implemented it?
- Was the code reviewed by a second engineer?
- Was it tested before release?
- Did it run in a test environment first?
- Is there a record of when it reached production?
- Did approval come before that?
- Is the risk assessed and a rollback plan written?
- Was it closed out?

It shows the result where people already work:

- **Issue panel.** The verdict for this change, a timeline of what happened in order with the out-of-order step marked in red, each control with the evidence behind it, and the exact step that closes a gap.
- **Project page.** Readiness across recent changes, the weakest control, and a red banner for changes that went ahead without valid approval.
- **Confluence report.** A point-in-time page with the summary, the policy that was applied, the exceptions and the full evidence per change. This is the thing you hand to the auditor.
- **Rovo agent.** Ask "is this change audit-ready?" and get the same answer, with the steps to fix it.
- **MCP tools.** The same four read-only checks for external agents through the Atlassian MCP server. Checked with Claude Code as the client: connected to the app's endpoint, signed in, asked whether a change was audit-ready, and got the app's assessment back, the same five gaps and the same timeline the issue panel shows. An open `SKILL.md` in the repository (`skills/change-evidence/SKILL.md`) tells a third-party agent when and how to call the tools.
- **Teamwork Graph.** Pull requests and deployments that connected dev tools (GitHub, Bitbucket, GitLab) linked to the work item are read from the Teamwork Graph: who wrote the code, who approved the review, and when it reached which environment. No setup in the project.
- **Pipeline endpoint.** For tools that do not report to Atlassian, one HTTP step in CI records builds, pull requests and deployments against the issue.

On the demo site this is running against a real GitHub repository. For one change the graph returned a pull request merged with no second reviewer and a production deployment with no independent approval; the app flagged both on the timeline without anyone entering anything. Another change, approved by someone who did not build it, tested and then deployed, comes out audit-ready.

It also works on a stock Jira Service Management project with no pipeline at all: the workflow's own history (who moved the change to "Awaiting implementation", who moved it to "Implementing", and when) is enough to catch a change implemented before approval or approved by its own implementer.

## How it is different

Most checklist apps ask people to tick boxes. This one refuses to take anyone's word for it:

- Approvals are only ever read from Jira. Neither a pipeline nor a person can record one.
- An approval from the person who raised or implemented the change does not count.
- An approval made by an automation rule does not count as a person approving.
- An approval that was later rejected is void.
- A test run that finished after the release is not evidence of testing before it.
- Evidence typed in by hand is shown with who typed it, and can never produce a clean pass. It produces "needs review".
- A hand entry can never overwrite what a pipeline reported.

There are five verdicts, not two: audit-ready, needs review, gaps, in progress, and no change made. "Needs review" is the honest middle: nothing is missing, but a person has to judge something, such as an emergency change approved nine hours after the fix.

## How I built it

- **Forge**, UI Kit (`@forge/react`) for the issue panel and project page, Forge KVS for policy and evidence, a web trigger for the pipeline endpoint.
- **Teamwork Graph API** (`requestTeamworkGraph`, curated queries `jiraWorkItemLinkedExternalPullRequests` and `jiraWorkItemLinkedExternalDeployments`) for the development evidence. A failed read is reported as evidence the app could not read, and never as a clean result.
- **Rovo**: a `rovo:agent` with four actions, and the same actions exposed as tools through `rovo:mcp`.
- **Jira and Jira Service Management REST APIs** for issues, history and approvals; **Confluence v2 API** for the report.
- The controls are a pure engine with no Forge imports, so the panel, the dashboard, the report, the agent and the MCP tools all get their answer from the same code. It has 157 unit tests.
- The Samples tab runs the real engine over six made-up changes, so a new user sees what a checked change looks like before any of their own data qualifies.

## Challenges

- **False assurance.** The first version had a dozen ways to show green on evidence that was missing, late or self-supplied. I had the code reviewed adversarially, turned every finding into a regression test, and added the "needs review" verdict so the tool never has to choose between a false pass and a false alarm.
- **Reading linked pull requests and deployments.** There is no documented REST call that returns the development information linked to an issue. The Teamwork Graph has it. The API reports failures inside a successful response and returns an empty list when a scope is missing, so the app treats anything but a clean answer as "could not read", which sends the change to a person instead of passing it.
- **Real data.** GitHub does not share the pull request author's name with Atlassian, so the graph returns an author with no name. The app shows that as an author it cannot match, and does not assume the author differs from the approver. Running against a real service project also showed things the tests had not: Automation for Jira was being counted as an approver, standard (pre-approved) changes were being asked for approval, and the "Backout plan" and "Change risk" fields were being ignored.

## What I learned

Jira's issue history is a better audit trail than most teams realise. Who moved what, and when, cannot be edited afterwards. Most of what an auditor asks can be answered from it without any integration at all.

## What's next

- Builds and commits from the Teamwork Graph, which need a persisted Cypher query.
- Scheduled reports, and a notification when a change is implemented before approval.
- Marketplace listing.

## Built with

forge, teamwork-graph, rovo, atlassian-mcp, jira, jira-service-management, confluence, javascript, react, node.js

## Testing instructions for judges

**Installation link** (Jira, with Confluence optional):

https://developer.atlassian.com/console/install/7319a052-74cd-421d-9466-5aa91e4c3ccf?signature=AYABeCPiNaVPguH0V5G%2BcJqCrJAAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBUiAH28ng%2BifcqlOrrwEasgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNv6p41gsm4VSjhtcQIBEIA7%2B3iUZECAhoklodVJ17R1VXDi9eNeey%2F34C6tTVC9Tv0cv7x4856L0ehR27VCwHTqP8U9hrFyxBYgm6YAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGpbH9SQr9KL%2FjWjU0gC9ObAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM%2BO3lvI188mUEg4GMAgEQgDuy7pN2GYdgudWlshDh%2BEN9cMBCdBS%2BUCw5oxhvYn3UYpl4zmgwtmzxKWjx2%2BhpcdGvCMCosJio2uSYTgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEASdIXg2FMBsEpUdGowYl40YAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAydOi5Zaih6elnUx80CARCAOzfKJD1UiCb%2B1vN0vcYS7%2BSkmPpyU2VBUmfX2XQTdR9%2Fntkt8dK5VvtMMTVpiCEaYaFUQkDqJ63UFd4fAgAAAAAMAAAQAAAAAAAAAAAAAAAAAOZpdRlJ4wun1yMSNOwKg%2Fn%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJJZmg%2B9itzQpOTUIHXwUUgrWCBf%2BLxSNR%2B6CwkDMOy%2FhXgh%2BlDC6lL7mVcHi%2FPZCcIu6xOCoQsX9GFehk6MRo7qI8%3D&product=jira&product=confluence

**Source code:** https://github.com/bhavishyajain545/change-evidence

**Privacy policy:** https://github.com/bhavishyajain545/change-evidence/blob/main/PRIVACY.md

1. Install with the installation link on a site that has Jira (Confluence is optional). The Teamwork Graph scopes need an organization admin to install.
2. Open any Jira project and choose **Change Evidence** in the project sidebar.
3. Open the **Samples** tab first. It shows six sample changes assessed by the real controls, with nothing read from or written to your site.
4. On **Overview**, pick a longer time window if the project has no recent activity. If the setup card offers it, click **Assess only … Change**.
5. Open any issue, click the **Change Evidence** button in the issue toolbar, and read the panel.
6. Optional: on the **Pipeline** tab create a token and run the curl example against one of your issues, then re-check the panel.
7. Optional: on the **Report** tab choose a Confluence space and publish.
8. Optional: open Rovo chat on an issue, choose **Change Evidence Auditor** from the agent selector at the top of the chat and ask "Is this change audit-ready?".
9. Optional, MCP: in Atlassian Administration open Apps > Sites > your site > Connected apps > change-evidence > View app details, and under Tools choose **Enable tools**. Then connect a client, for example `claude mcp add --transport http change-evidence https://mcp.atlassian.com/forge/7319a052-74cd-421d-9466-5aa91e4c3ccf`, sign in, and ask "Is CHG-123 audit-ready?".

A Jira Service Management project with the IT service management template gives the richest result, because its changes have approvals, a "Change type" and an "Implementing" status.
