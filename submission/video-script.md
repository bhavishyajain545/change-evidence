# Demo video script (target 2:45, limit 5:00)

Each scene: what is on screen, and the narration. Narration is about 390 words, which is roughly 2 minutes 40 seconds at a calm pace.

## 1. The problem (0:00–0:20)
**Screen:** the IT Operations change queue in Jira.

> Twice a year an auditor picks thirty changes and asks five questions about each. Who approved it? Were they independent? Was it tested? When did it go live? And did approval come first? The answers are in Jira, but finding them takes days, months after anything could be fixed.

## 2. One change (0:20–0:55)
**Screen:** open ITO-9599, click the Change Evidence button, scroll the panel.

> Change Evidence answers those questions on the issue itself. This change is not audit-ready. Segregation of duties fails: Mitch Davis raised it, approved it, and moved it into implementation himself. Nobody typed that in. The app read it from Jira's own history, which cannot be edited afterwards. Every control shows its evidence and the step that closes the gap.

## 3. A standard change (0:55–1:10)
**Screen:** open ITO-9596, panel.

> It understands how change management works. A standard change is pre-approved, so approval controls do not apply. The risk and the backout plan are read from the fields the team already fills in.

## 4. The project (1:10–1:40)
**Screen:** project page, Overview with "Last 2 years", the red banner, the controls table.

> Across the project, one page shows where the process leaks. One change went ahead without valid approval. Rollback plans are written for only seventeen percent. This is a stock Jira Service Management site with no pipeline connected: everything here came from the workflow.

## 5. No trust in hand-typed evidence (1:40–2:00)
**Screen:** Samples tab, open "Evidence typed in by hand".

> The app never takes anyone's word for it. Evidence recorded by hand is shown with who recorded it and can never produce a clean pass. It produces "needs review". Approvals cannot be recorded at all. They only come from Jira.

## 6. Pipeline (2:00–2:15)
**Screen:** Pipeline tab, the GitHub Actions snippet; then a terminal running the curl example and returning 201.

> For teams with a pipeline, one step records builds and deployments against the issue. The token only works for its own project.

## 7. Report and Rovo (2:15–2:45)
**Screen:** Report tab, publish; the Confluence page. Then Rovo chat on ITO-9599 with the Change Evidence Auditor answering.

> One click publishes the evidence to Confluence: the summary, the policy that was applied, the exceptions, and every change. That is what you hand the auditor. And the same checks are available to Rovo, and to any agent through the Atlassian MCP server. Ask if a change is audit-ready, and get the same answer, with what to fix. Change Evidence: find the audit finding while there is still time to fix it.
