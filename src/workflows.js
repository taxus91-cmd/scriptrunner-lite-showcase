import api, { route } from '@forge/api';
import { postIssueComment, setShowcaseMeta } from './meta.js';
import { appendAuditEntry, getPostFunctionConfig, recordModuleRun } from './store.js';

/**
 * Workflow Post Function (`stamp-closed-date`).
 * Runs asynchronously AFTER Jira commits the transition — cannot roll back transitions on failure,
 * so every step logs errors cleanly and records an audit entry.
 */
export async function handleTransitionPostFunction(event, context, deps = {}) {
  const issue = event?.issue;
  const issueKey = issue?.key || issue?.id;
  if (!issueKey) {
    console.warn('[post-function] Missing issue key in transition payload.');
    return { ok: false, reason: 'missing_issue_key' };
  }

  const closedAt = deps.nowIso || new Date().toISOString();
  const transitionName = event?.transition?.transitionName || 'Transition';

  try {
    const config = await getPostFunctionConfig(deps);
    let updatedMeta = null;

    if (config.stampClosedAt !== false) {
      updatedMeta = await setShowcaseMeta(issueKey, { closedAt }, deps);
    }

    if (config.postAuditComment) {
      await postIssueComment(
        issueKey,
        `[ScriptForge Post Function] Transition "${transitionName}" completed. Stamped closedAt=${closedAt} in properties/showcase.meta.`,
        deps
      );
    }

    let createdSubtaskKey = null;
    if (config.createFollowUpSubtask && issue?.fields?.project?.id) {
      const forgeApi = deps?.api || api;
      const summary = `${config.followUpSummaryPrefix || 'Post-closure verification: '}${issue?.fields?.summary || issueKey}`;
      const res = await forgeApi.asApp().requestJira(route`/rest/api/3/issue`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            project: { id: issue.fields.project.id },
            parent: { key: issueKey },
            issuetype: { name: 'Sub-task' },
            summary
          }
        })
      });
      if (res.ok) {
        const created = await res.json();
        createdSubtaskKey = created?.key || null;
      } else {
        console.warn(`[post-function] Optional subtask creation skipped (${res.status}).`);
      }
    }

    await recordModuleRun(
      'stamp-closed-date',
      'success',
      `Stamped closedAt on ${issueKey} (${transitionName})`,
      deps
    );
    await appendAuditEntry(
      {
        module: 'stamp-closed-date',
        issueKey,
        action: 'post_function_stamp_closed',
        status: 'success',
        details: `Stamped closedAt=${closedAt} after "${transitionName}"${createdSubtaskKey ? `; created subtask ${createdSubtaskKey}` : ''}.`
      },
      deps
    );

    return { ok: true, issueKey, closedAt, meta: updatedMeta, createdSubtaskKey };
  } catch (err) {
    // Post functions execute asynchronously post-commit: log failure without throwing unhandled crash
    console.error(`[post-function] Non-rollbackable failure on ${issueKey}:`, err);
    await recordModuleRun('stamp-closed-date', 'error', `${issueKey}: ${err.message}`, deps);
    await appendAuditEntry(
      {
        module: 'stamp-closed-date',
        issueKey,
        action: 'post_function_stamp_closed',
        status: 'error',
        details: `Async post-function failed (transition already committed): ${err.message}`
      },
      deps
    );
    return { ok: false, issueKey, error: err.message };
  }
}
