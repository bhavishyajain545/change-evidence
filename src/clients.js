/** Forge-bound dependencies. The only file besides store.js that imports Forge APIs for data access. */

import api, { getAppContext, route } from '@forge/api';
import { store } from './services/store.js';

/** The site this invocation is running for. */
function cloudId() {
  try {
    return getAppContext().installation?.contexts?.find((c) => c.cloudId)?.cloudId ?? null;
  } catch {
    return null;
  }
}

/** Calls made with the current user's permissions. Used for everything a person triggers. */
export function asUser() {
  return {
    // Teamwork Graph answers only as a user, so asApp() has no graph client.
    graph: {
      request: (query, variables, operationName) => api.asUser().requestTeamworkGraph(query, variables, operationName),
      cloudId,
    },
    jira: { request: (path, options) => api.asUser().requestJira(path, options) },
    confluence: { request: (path, options) => api.asUser().requestConfluence(path, options) },
    route,
    store,
  };
}

/** Calls made as the app. Used only by the web trigger, which has no user. */
export function asApp() {
  return {
    jira: { request: (path, options) => api.asApp().requestJira(path, options) },
    route,
    store,
  };
}
