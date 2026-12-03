# Privacy policy: Change Evidence

Last updated: 3 December 2026

Change Evidence is a Forge app for Jira and Confluence, built and run by Bhavishya Jain as an individual developer. This page says what the app reads, what it stores, and where.

## Where the app runs

The app runs entirely on Atlassian Forge. Its code and its storage are hosted by Atlassian. It makes no calls to any server outside Atlassian, and it has no analytics, advertising or tracking of its own.

## What the app reads

To check a change, the app reads from your Atlassian site, with the permissions of the person using it:

- the Jira issue: its fields, status history, links and attachment names;
- Jira Service Management approvals on that issue;
- pull requests and deployments that your connected development tools have linked to the issue, through the Atlassian Teamwork Graph;
- the names of Confluence spaces, when you choose where to publish a report.

This is read when you open the app and is not copied anywhere outside your site, except as described below.

## What the app stores

The app stores the following in Forge storage for your site:

- **The change policy for each project**: the settings an administrator chooses on the Policy tab.
- **Evidence recorded against an issue**: builds, pull requests and deployments sent by your pipeline, or entered by hand in the issue panel. Each entry keeps what was sent (for example a pipeline name, a link, a time, and the names of a pull request's author and reviewers if your pipeline sends them). An entry made by hand also keeps the **display name and Atlassian account id of the person who recorded it**, and when.
- **A hash of each project's pipeline token.** The token itself is shown once and is not stored.

That is the only personal data the app stores: names and account ids attached to evidence entries.

## What the app writes to your site

When you publish a report, the app creates a Confluence page in the space you choose. The page contains the assessment of each change, including the names of the people who raised, approved and implemented it, as they appear in Jira.

## Who can see it

Stored data is visible only inside your Atlassian site, to people who can already see the issue or project it belongs to. The developer has no access to your site's data. Atlassian may share app logs with the developer for troubleshooting if your site's administrators allow it; the app logs errors only, and an error message can name an issue key but not the issue's content.

## Keeping and deleting data

Evidence entered by hand can be removed from the issue panel by anyone who can edit the issue. Uninstalling the app removes its storage for your site in line with Atlassian's Forge data retention rules. Confluence pages the app published are ordinary pages in your space and stay until you delete them.

## Personal data declaration

Because the app stores Atlassian account ids with hand-recorded evidence, it is declared to Atlassian as an app that stores personal data.

## Contact

Questions or requests about this policy: jainbhavishya545@gmail.com
