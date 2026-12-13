import api, { route } from '@forge/api';

export const META_PROPERTY_KEY = 'showcase.meta';

export const EMPTY_META = Object.freeze({
  escalatedAt: null,
  closedAt: null,
  lastStalePingAt: null,
  rootCauseSummary: null
});

/**
 * Normalize a raw showcase.meta payload into the canonical 4-field schema.
 */
export function normalizeMeta(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    escalatedAt: typeof src.escalatedAt === 'string' && src.escalatedAt.trim() ? src.escalatedAt : null,
    closedAt: typeof src.closedAt === 'string' && src.closedAt.trim() ? src.closedAt : null,
    lastStalePingAt:
      typeof src.lastStalePingAt === 'string' && src.lastStalePingAt.trim() ? src.lastStalePingAt : null,
    rootCauseSummary:
      typeof src.rootCauseSummary === 'string' && src.rootCauseSummary.trim() ? src.rootCauseSummary.trim() : null
  };
}

/**
 * Build an Atlassian Document Format (ADF) comment body from plain text.
 */
export function buildAdfComment(text) {
  const lines = String(text || '').split('\n').filter((line) => line.trim().length > 0);
  const content = (lines.length ? lines : ['']).map((line) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: line }]
  }));
  return {
    type: 'doc',
    version: 1,
    content
  };
}

/**
 * Check whether an issue has already been escalated (idempotency guard).
 */
export function isAlreadyEscalated(meta) {
  return Boolean(meta && typeof meta.escalatedAt === 'string' && meta.escalatedAt.trim().length > 0);
}

/**
 * Check whether an issue was already pinged by the stale-issue job within the cooldown window.
 */
export function isRecentlyStalePinged(meta, nowMs = Date.now(), cooldownHours = 24) {
  if (!meta || !meta.lastStalePingAt) return false;
  const parsed = Date.parse(meta.lastStalePingAt);
  if (Number.isNaN(parsed)) return false;
  const diffMs = nowMs - parsed;
  return diffMs >= 0 && diffMs < cooldownHours * 60 * 60 * 1000;
}

function getApi(deps) {
  return deps?.api || api;
}

/**
 * Read properties/showcase.meta from a Jira issue. Returns normalized empty meta on 404.
 */
export async function getShowcaseMeta(issueIdOrKey, deps = {}) {
  const forgeApi = getApi(deps);
  const res = await forgeApi
    .asApp()
    .requestJira(route`/rest/api/3/issue/${issueIdOrKey}/properties/${META_PROPERTY_KEY}`, {
      headers: { Accept: 'application/json' }
    });

  if (res.status === 404) {
    return normalizeMeta({});
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Failed to read ${META_PROPERTY_KEY} for ${issueIdOrKey}: ${res.status} ${body}`);
  }
  const data = await res.json();
  return normalizeMeta(data?.value ?? data);
}

/**
 * Merge patch into properties/showcase.meta and persist via Jira Issue Properties API.
 */
export async function setShowcaseMeta(issueIdOrKey, patch, deps = {}) {
  const forgeApi = getApi(deps);
  const existing = deps.currentMeta ? normalizeMeta(deps.currentMeta) : await getShowcaseMeta(issueIdOrKey, deps);
  const next = normalizeMeta({ ...existing, ...patch });

  const res = await forgeApi
    .asApp()
    .requestJira(route`/rest/api/3/issue/${issueIdOrKey}/properties/${META_PROPERTY_KEY}`, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(next)
    });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Failed to write ${META_PROPERTY_KEY} for ${issueIdOrKey}: ${res.status} ${body}`);
  }
  return next;
}

/**
 * Post a plain-text comment formatted as ADF onto a Jira issue.
 */
export async function postIssueComment(issueIdOrKey, text, deps = {}) {
  const forgeApi = getApi(deps);
  const res = await forgeApi
    .asApp()
    .requestJira(route`/rest/api/3/issue/${issueIdOrKey}/comment`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ body: buildAdfComment(text) })
    });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Failed to post comment on ${issueIdOrKey}: ${res.status} ${body}`);
  }
  return res.json().catch(() => ({ ok: true }));
}

/**
 * Execute a JQL search via Jira Cloud's modern POST /rest/api/3/search/jql endpoint.
 */
export async function searchIssuesJql(
  jql,
  { maxResults = 50, fields = ['summary', 'status', 'priority', 'issuetype', 'updated', 'assignee', 'labels'] } = {},
  deps = {}
) {
  const forgeApi = getApi(deps);
  const res = await forgeApi.asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      jql,
      maxResults,
      fields
    })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`JQL search failed (${res.status}): ${body}`);
  }
  const data = await res.json();
  return Array.isArray(data?.issues) ? data.issues : [];
}

/**
 * Add one or more labels to an issue using Jira update operations.
 */
export async function addIssueLabels(issueIdOrKey, labels, deps = {}) {
  const cleanLabels = (Array.isArray(labels) ? labels : [labels])
    .map((l) => String(l || '').trim())
    .filter(Boolean);
  if (!cleanLabels.length) return { updated: false };

  const forgeApi = getApi(deps);
  const res = await forgeApi.asApp().requestJira(route`/rest/api/3/issue/${issueIdOrKey}`, {
    method: 'PUT',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      update: {
        labels: cleanLabels.map((label) => ({ add: label }))
      }
    })
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Failed to add labels to ${issueIdOrKey}: ${res.status} ${body}`);
  }
  return { updated: true, labels: cleanLabels };
}
