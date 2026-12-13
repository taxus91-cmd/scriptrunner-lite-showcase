import { getShowcaseMeta, searchIssuesJql } from './meta.js';
import { recordModuleRun } from './store.js';

export const MIN_STALE_DAYS = 1;
export const MAX_STALE_DAYS = 90;
export const DEFAULT_JQL_STALE_DAYS = 5;
export const MAX_JQL_ISSUES = 200;

/**
 * Safely parse a JQL `days` argument (accepts "5", "5d", 5, " 12D ").
 * Defaults to 5 on invalid input and clamps to [1..90].
 */
export function parseDaysArg(raw, fallback = DEFAULT_JQL_STALE_DAYS) {
  if (raw === null || raw === undefined) return fallback;
  const cleaned = String(raw).trim().replace(/d$/i, '');
  if (!/^-?\d+$/.test(cleaned)) return fallback;
  const parsed = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed < MIN_STALE_DAYS) return MIN_STALE_DAYS;
  if (parsed > MAX_STALE_DAYS) return MAX_STALE_DAYS;
  return parsed;
}

function extractClause(args) {
  const clause = args?.clause || args || {};
  const operator = String(clause.operator || 'in').toLowerCase();
  const rawArgs = Array.isArray(clause.arguments)
    ? clause.arguments
    : Array.isArray(args?.arguments)
      ? args.arguments
      : [];
  return { operator, arguments: rawArgs };
}

function buildIdListJql(ids, operator) {
  const unique = [...new Set(ids.filter((id) => /^\d+$/.test(String(id))))].slice(0, MAX_JQL_ISSUES);
  const isNegated = operator === 'not in';
  if (unique.length === 0) {
    return isNegated ? 'id is not EMPTY' : 'id in (-1)';
  }
  return isNegated ? `id not in (${unique.join(', ')})` : `id in (${unique.join(', ')})`;
}

/**
 * Forge jira:jqlFunction handler for `showcaseStaleIssues(days)`.
 * Returns a valid Jira JQL fragment ({ jql: "id in (...)" }) within Forge limits.
 */
export async function handleResolveStaleIssues(args, deps = {}) {
  const { operator, arguments: fnArgs } = extractClause(args);
  const days = parseDaysArg(fnArgs[0]);
  const query = `status = "In Progress" AND updated <= -${days}d ORDER BY updated ASC`;

  const issues = await searchIssuesJql(
    query,
    { maxResults: MAX_JQL_ISSUES, fields: ['summary', 'status', 'updated'] },
    deps
  );

  const ids = issues.map((i) => String(i.id || '')).filter(Boolean);
  const keys = issues.map((i) => i.key).filter(Boolean);
  const jql = buildIdListJql(ids, operator);

  await recordModuleRun(
    'stale-issues-jql',
    'success',
    `showcaseStaleIssues("${days}") matched ${issues.length} issue(s)`,
    deps
  );

  return {
    jql,
    meta: { days, operator, matchedCount: issues.length, issueKeys: keys }
  };
}

/**
 * Interactive Admin preview for `issue in showcaseStaleIssues("<days>")` including showcase.meta JSON.
 */
export async function previewStaleIssuesJql(rawDays, deps = {}) {
  const days = parseDaysArg(rawDays);
  const query = `status = "In Progress" AND updated <= -${days}d ORDER BY updated ASC`;
  const issues = await searchIssuesJql(
    query,
    { maxResults: 25, fields: ['summary', 'status', 'priority', 'issuetype', 'updated', 'assignee'] },
    deps
  );

  const enriched = await Promise.all(
    issues.map(async (issue) => {
      let meta = null;
      try {
        meta = await getShowcaseMeta(issue.key, deps);
      } catch {
        meta = null;
      }
      return {
        id: issue.id,
        key: issue.key,
        summary: issue.fields?.summary || '',
        status: issue.fields?.status?.name || 'In Progress',
        priority: issue.fields?.priority?.name || 'Medium',
        issueType: issue.fields?.issuetype?.name || 'Task',
        updated: issue.fields?.updated || null,
        assignee: issue.fields?.assignee?.displayName || 'Unassigned',
        showcaseMeta: meta
      };
    })
  );

  return {
    jqlExpression: `issue in showcaseStaleIssues("${days}")`,
    resolvedJql: buildIdListJql(
      issues.map((i) => i.id),
      'in'
    ),
    days,
    total: enriched.length,
    issues: enriched
  };
}

/**
 * Forge jira:jqlFunction handler for `issuesWithShowcaseMeta(field)`.
 * Valid fields: escalatedAt, closedAt, lastStalePingAt, rootCauseSummary.
 */
export async function handleResolveMetaIssues(args, deps = {}) {
  const { operator, arguments: fnArgs } = extractClause(args);
  const allowedFields = new Set(['escalatedAt', 'closedAt', 'lastStalePingAt', 'rootCauseSummary']);
  const requested = String(fnArgs[0] || 'escalatedAt').trim();
  const field = allowedFields.has(requested) ? requested : 'escalatedAt';

  // Fetch recent issues bounded by project is not EMPTY and inspect showcase.meta
  const candidates = await searchIssuesJql(
    'project is not EMPTY ORDER BY updated DESC',
    { maxResults: 50, fields: ['summary'] },
    deps
  );

  const matchedIds = [];
  for (const issue of candidates) {
    try {
      const meta = await getShowcaseMeta(issue.key || issue.id, deps);
      if (meta && meta[field]) {
        matchedIds.push(String(issue.id));
      }
    } catch {
      // ignore individual read errors
    }
  }

  return { jql: buildIdListJql(matchedIds, operator) };
}

/**
 * Forge jira:jqlFunction handler for `linkedIssuesOfQuery(subquery)`.
 * Classic ScriptRunner Enhanced Search pattern: returns all issues linked to issues matching subquery.
 */
export async function handleResolveLinkedIssues(args, deps = {}) {
  const { operator, arguments: fnArgs } = extractClause(args);
  const subquery = String(fnArgs[0] || '').trim();
  if (!subquery) {
    return { jql: buildIdListJql([], operator) };
  }

  const sources = await searchIssuesJql(
    subquery,
    { maxResults: 50, fields: ['issuelinks'] },
    deps
  );

  const linkedIds = [];
  for (const issue of sources) {
    for (const link of issue?.fields?.issuelinks || []) {
      const target = link.outwardIssue || link.inwardIssue;
      if (target?.id) linkedIds.push(String(target.id));
    }
  }

  return { jql: buildIdListJql(linkedIds, operator) };
}

/**
 * Forge jira:jqlFunction handler for `subtasksOfQuery(subquery)`.
 * Classic ScriptRunner Enhanced Search pattern: returns subtasks whose parents match subquery.
 */
export async function handleResolveSubtasksOf(args, deps = {}) {
  const { operator, arguments: fnArgs } = extractClause(args);
  const subquery = String(fnArgs[0] || '').trim();
  if (!subquery) {
    return { jql: buildIdListJql([], operator) };
  }

  const parents = await searchIssuesJql(
    subquery,
    { maxResults: 50, fields: ['subtasks'] },
    deps
  );

  const subtaskIds = [];
  for (const issue of parents) {
    for (const sub of issue?.fields?.subtasks || []) {
      if (sub?.id) subtaskIds.push(String(sub.id));
    }
  }

  return { jql: buildIdListJql(subtaskIds, operator) };
}
