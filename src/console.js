import api, { route } from '@forge/api';
import {
  addIssueLabels,
  getShowcaseMeta,
  postIssueComment,
  searchIssuesJql,
  setShowcaseMeta
} from './meta.js';
import { appendAuditEntry } from './store.js';
import { interpolateVaultTokens, listVaultSecrets } from './vault.js';

function getApi(deps) {
  return deps?.api || api;
}

/**
 * Mode 1: Evaluate a native Jira Expression via POST /rest/api/3/expression/eval.
 * Ideal for live testing Workflow Validators, Workflow Conditions, and issue/property inspection.
 */
export async function evaluateJiraExpression({ expression, issueKey, jql }, deps = {}) {
  const expr = String(expression || '').trim();
  if (!expr) {
    throw new Error('Jira expression cannot be empty.');
  }

  const startedAt = Date.now();
  const context = {};
  if (issueKey && String(issueKey).trim()) {
    context.issue = { key: String(issueKey).trim().toUpperCase() };
  }
  if (jql && String(jql).trim()) {
    context.issues = { jql: { query: String(jql).trim(), maxResults: 20 } };
  }

  const forgeApi = getApi(deps);
  const res = await forgeApi.asApp().requestJira(route`/rest/api/3/expression/eval`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      expression: expr,
      context
    })
  });

  const elapsedMs = Date.now() - startedAt;
  const payload = await res.json().catch(() => ({}));

  if (!res.ok) {
    const errorMsg =
      (Array.isArray(payload.errorMessages) && payload.errorMessages.join('; ')) ||
      JSON.stringify(payload.errors || payload) ||
      `HTTP ${res.status}`;
    await appendAuditEntry(
      {
        module: 'script-console',
        issueKey: context.issue?.key || null,
        action: 'eval_jira_expression',
        status: 'error',
        details: `Expression failed (${elapsedMs}ms): ${errorMsg}`
      },
      deps
    );
    return { ok: false, mode: 'jira-expression', elapsedMs, error: errorMsg, raw: payload };
  }

  await appendAuditEntry(
    {
      module: 'script-console',
      issueKey: context.issue?.key || null,
      action: 'eval_jira_expression',
      status: 'success',
      details: `Evaluated expression in ${elapsedMs}ms.`
    },
    deps
  );

  return {
    ok: true,
    mode: 'jira-expression',
    elapsedMs,
    value: payload.value,
    meta: payload.meta || null
  };
}

/**
 * Mode 2: Execute a structured, sandbox-safe ScriptRunner Admin Playbook (JSON DSL)
 * inside Forge Node.js without unsafe eval().
 *
 * Supported actions:
 * - search_and_inspect: { action, jql, maxResults, includeMeta }
 * - bulk_add_label:     { action, jql, label, dryRun, maxResults }
 * - bulk_comment:       { action, jql, comment, dryRun, maxResults }
 * - stamp_meta:         { action, issueKey, patch, dryRun }
 * - vault_check:        { action, secretName }  (verifies secret exists without leaking value!)
 */
export async function runAdminPlaybook({ playbookJson }, deps = {}) {
  const startedAt = Date.now();
  let spec;
  try {
    spec = typeof playbookJson === 'string' ? JSON.parse(playbookJson) : playbookJson;
  } catch (err) {
    return {
      ok: false,
      mode: 'playbook',
      elapsedMs: Date.now() - startedAt,
      error: `Invalid Playbook JSON: ${err.message}`
    };
  }

  if (!spec || typeof spec !== 'object' || !spec.action) {
    return {
      ok: false,
      mode: 'playbook',
      elapsedMs: Date.now() - startedAt,
      error: 'Playbook must be a JSON object with an "action" property.'
    };
  }

  const dryRun = spec.dryRun !== undefined ? Boolean(spec.dryRun) : true;
  const maxResults = Math.min(Math.max(Number(spec.maxResults) || 10, 1), 25);
  const logs = [];
  let result = null;

  try {
    switch (spec.action) {
      case 'search_and_inspect': {
        const jql = String(spec.jql || 'project is not EMPTY ORDER BY updated DESC');
        logs.push(`Running JQL search (maxResults=${maxResults}): ${jql}`);
        const issues = await searchIssuesJql(
          jql,
          { maxResults, fields: ['summary', 'status', 'priority', 'issuetype', 'updated'] },
          deps
        );
        const rows = [];
        for (const issue of issues) {
          const meta = spec.includeMeta ? await getShowcaseMeta(issue.key, deps) : undefined;
          rows.push({
            key: issue.key,
            summary: issue.fields?.summary || '',
            status: issue.fields?.status?.name || '',
            priority: issue.fields?.priority?.name || '',
            ...(spec.includeMeta ? { showcaseMeta: meta } : {})
          });
        }
        logs.push(`Matched ${rows.length} issue(s).`);
        result = { count: rows.length, issues: rows };
        break;
      }

      case 'bulk_add_label': {
        const jql = String(spec.jql || '');
        const label = String(spec.label || '').trim();
        if (!jql || !label) throw new Error('bulk_add_label requires "jql" and "label".');
        const issues = await searchIssuesJql(jql, { maxResults, fields: ['summary', 'labels'] }, deps);
        logs.push(`Matched ${issues.length} issue(s) for label "${label}" (dryRun=${dryRun}).`);
        const updatedKeys = [];
        for (const issue of issues) {
          if (!dryRun) {
            await addIssueLabels(issue.key, [label], deps);
          }
          updatedKeys.push(issue.key);
        }
        result = { dryRun, label, affectedCount: updatedKeys.length, issueKeys: updatedKeys };
        break;
      }

      case 'bulk_comment': {
        const jql = String(spec.jql || '');
        const commentTemplate = String(spec.comment || '').trim();
        if (!jql || !commentTemplate) throw new Error('bulk_comment requires "jql" and "comment".');
        const { resolved, missing } = await interpolateVaultTokens(commentTemplate, deps);
        if (missing.length) {
          logs.push(`Warning: unresolved vault secret(s): ${missing.join(', ')}`);
        }
        const issues = await searchIssuesJql(jql, { maxResults, fields: ['summary'] }, deps);
        logs.push(`Matched ${issues.length} issue(s) for comment (dryRun=${dryRun}).`);
        const commentedKeys = [];
        for (const issue of issues) {
          if (!dryRun) {
            await postIssueComment(issue.key, resolved, deps);
          }
          commentedKeys.push(issue.key);
        }
        result = { dryRun, affectedCount: commentedKeys.length, issueKeys: commentedKeys };
        break;
      }

      case 'stamp_meta': {
        const issueKey = String(spec.issueKey || '').trim().toUpperCase();
        const patch = spec.patch && typeof spec.patch === 'object' ? spec.patch : null;
        if (!issueKey || !patch) throw new Error('stamp_meta requires "issueKey" and "patch" object.');
        const before = await getShowcaseMeta(issueKey, deps);
        const after = dryRun ? { ...before, ...patch } : await setShowcaseMeta(issueKey, patch, deps);
        logs.push(`${dryRun ? '[DRY-RUN] Would update' : 'Updated'} properties/showcase.meta on ${issueKey}.`);
        result = { dryRun, issueKey, before, after };
        break;
      }

      case 'vault_check': {
        const secretName = String(spec.secretName || '').trim().toUpperCase();
        const secrets = await listVaultSecrets(deps);
        const found = secrets.find((s) => s.name === secretName);
        logs.push(
          found
            ? `Secret ${secretName} is present in encrypted KVS vault (preview: ${found.maskedPreview}).`
            : `Secret ${secretName} was not found in vault.`
        );
        result = {
          secretName,
          exists: Boolean(found),
          maskedPreview: found?.maskedPreview || null,
          updatedAt: found?.updatedAt || null
        };
        break;
      }

      default:
        throw new Error(
          `Unsupported action "${spec.action}". Supported actions: search_and_inspect, bulk_add_label, bulk_comment, stamp_meta, vault_check.`
        );
    }

    const elapsedMs = Date.now() - startedAt;
    await appendAuditEntry(
      {
        module: 'script-console',
        action: `playbook:${spec.action}`,
        status: 'success',
        details: `Playbook "${spec.action}" completed in ${elapsedMs}ms (dryRun=${dryRun}).`
      },
      deps
    );
    return { ok: true, mode: 'playbook', action: spec.action, dryRun, elapsedMs, logs, value: result };
  } catch (err) {
    const elapsedMs = Date.now() - startedAt;
    await appendAuditEntry(
      {
        module: 'script-console',
        action: `playbook:${spec.action}`,
        status: 'error',
        details: `Playbook failed: ${err.message}`
      },
      deps
    );
    return { ok: false, mode: 'playbook', action: spec.action, elapsedMs, logs, error: err.message };
  }
}
