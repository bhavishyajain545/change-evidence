# Change Evidence

Audit-ready change records for Jira, built on Atlassian Forge for Codegeist 2026.

When an auditor samples a production change, a team has to show who approved it, that the approver did not also build it, that the code was reviewed and tested, when it reached production, and that approval came first. That evidence is spread across Jira, the code host and the delivery pipeline, and is usually assembled by hand weeks later.

Change Evidence checks each change against the project's policy as the work happens, shows what is missing while it can still be fixed, and publishes the evidence as a Confluence page.

## What it does

| Surface | What you get |
|---|---|
| Issue panel | Verdict for the change, each control with its evidence and the step that closes a gap |
| Project page | Readiness of released changes, results per control, changes deployed before approval, policy editor |
| Confluence report | Point-in-time page with summary, exceptions and full evidence per change |
| Rovo agent | "Is this change audit-ready?" answered from the same checks |
| MCP tools | The same four read-only tools for external agents, through the Atlassian MCP server; `skills/change-evidence/SKILL.md` tells an agent when and how to call them |
| Pipeline endpoint | One HTTP step in CI/CD records builds, pull requests and deployments against an issue |

## Controls

Approval, segregation of duties, peer review, testing, promotion through pre-production, production deployment recorded, approval before deployment, risk assessment, rollback plan, closure. Each is mapped to indicative SOX ITGC, ISO/IEC 27001:2022 and SOC 2 references. The mapping is a reading aid, not a certification.

Verdicts: audit-ready, needs review (nothing missing, but a person has to judge something, such as hand-recorded evidence or a retrospective emergency approval), gaps, in progress, and no change made.

Approvals are only ever read from Jira (Jira Service Management approvals and workflow transitions). A pipeline or a person can record that a build or deployment happened; neither can record an approval.

## Project layout

```
manifest.yml          Forge modules, scopes, Rovo agent, MCP server
src/engine/           Controls, policy, scoring, report builder. No Forge imports; fully unit-tested
src/services/         Jira and Confluence access behind an injectable client
src/index.js          UI resolvers
src/actions.js        Rovo actions, also exposed as MCP tools
src/webtrigger.js     Pipeline endpoint
src/frontend/         UI Kit issue panel and project page
tests/                node:test suites
```

## Develop

Forge CLI 16 needs Node 22 or 24. Both are installed inside this project, so the system Node version does not matter.

```
npm install
npm test
npm run forge -- login
npm run forge -- register
npm run forge -- deploy
npm run forge -- install
```

`forge register` replaces the placeholder app id in `manifest.yml`.

## Recording evidence from a pipeline

Create a token on the project page (Pipeline tab) and store it as a CI secret. A token only works for issues in the project it was created in.

```
curl -X POST "$CHANGE_EVIDENCE_URL" \
  -H 'Content-Type: application/json' \
  -H "X-Evidence-Token: $CHANGE_EVIDENCE_TOKEN" \
  -d '{"issueKey":"CHG-123","evidence":{"kind":"deployment","id":"release-482","environment":{"name":"production","type":"production"},"state":"successful"}}'
```

## Status

Deployed to the Forge production environment and installed on a Jira + Confluence demo site. 157 unit tests pass (`npm test`).

Checked by hand on the live site:

| Surface | Result |
|---|---|
| Issue panel | Works on service requests and real change requests |
| Project page | Overview, Samples, Policy, Pipeline and Report tabs render and load live data |
| Setup checklist | Detects a service project, the approval status in its workflow, and Confluence |
| Hand-recorded evidence | Record and remove both work; entries show who recorded them |
| Pipeline endpoint | Ten request cases return the expected status (401, 405, 201, 200, 422, 404, 400) |
| Confluence report | Publishes and renders, with working issue links |
| Rovo agent | Answers "Is this change audit-ready?" from the app's action |

Checked on 3 Dec 2026 in the production environment: the issue panel and dashboard, Teamwork Graph evidence from a connected GitHub repository, the pipeline endpoint called from GitHub Actions, the Confluence report, the Rovo agent, and the MCP tools from Claude Code as an external client (after an admin enabled the app's tools under Connected apps).

Known gaps:

- Pull requests and deployments linked by connected dev tools are read from the Teamwork Graph (seen returning data from a connected GitHub repository on 3 Dec 2026). When the graph answers with an error, the panel says the evidence could not be read and does not pass the change. Builds are not read from the graph: they come through the pipeline endpoint or the panel form. Changes with no pipeline use the workflow's implementation step as the record of when the change was made.
- The dashboard assesses the 25 most recently updated issues in the window.
- The issue panel can take several seconds to load on issues with many fields.
