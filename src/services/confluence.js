/** Publishes the audit report as a Confluence page, with the current user's permissions. */

import { JiraError, rethrowIfConsentNeeded } from './jira.js';

export async function listSpaces({ confluence, route }) {
  let response;
  try {
    response = await confluence.request(route`/wiki/api/v2/spaces?limit=50&status=current&sort=name`);
  } catch (error) {
    rethrowIfConsentNeeded(error);
    // Confluence is optional: the app also installs on sites without it.
    return { available: false, spaces: [] };
  }
  if (!response.ok) return { available: false, spaces: [] };
  const body = await response.json();
  return {
    available: true,
    spaces: (body.results ?? []).map((s) => ({ id: String(s.id), key: s.key, name: s.name })),
  };
}

/**
 * Create the report page. A page with the same title already existing in the
 * space is a real outcome (the report was published earlier today), so the
 * new page gets a time suffix instead of overwriting a point-in-time record.
 */
export async function publishReport({ confluence, route }, { spaceId, title, body }) {
  const create = (pageTitle) =>
    confluence.request(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ spaceId, status: 'current', title: pageTitle, body: { representation: 'storage', value: body } }),
    });

  let response = await create(title);
  if (response.status === 400) {
    const text = await response.text();
    if (/title/i.test(text) && /exist|same/i.test(text)) {
      const time = new Date().toISOString().slice(11, 16).replace(':', '');
      response = await create(`${title} ${time}Z`.slice(0, 255));
    } else {
      throw new JiraError('Confluence rejected the report page.', 400);
    }
  }
  if (response.status === 403 || response.status === 401) throw new JiraError('You do not have permission to create pages in that space.', response.status);
  if (response.status === 404) throw new JiraError('That Confluence space was not found.', 404);
  if (!response.ok) throw new JiraError(`Confluence returned an error creating the page (HTTP ${response.status}).`, response.status);

  const page = await response.json();
  const base = page._links?.base ?? '';
  const webui = page._links?.webui ?? '';
  return { id: String(page.id), title: page.title, url: base && webui ? `${base}${webui}` : null };
}
