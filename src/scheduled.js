import {
  addIssueLabels,
  getShowcaseMeta,
  isRecentlyStalePinged,
  postIssueComment,
  searchIssuesJql,
  setShowcaseMeta
} from './meta.js';
import { renderTemplate } from './listeners.js';
import { appendAuditEntry, listScheduledJobs, recordModuleRun } from './store.js';

export const DEFAULT_STALE_DAYS = 5;
export const DEFAULT_COOLDOWN_HOURS = 24;

/**
 * Execute the showcase daily stale check (and any enabled custom scheduled jobs).
 * Can be invoked by Forge's scheduledTrigger OR on-demand from the Admin Control Page.
 */
export async function handleCheckStaleIssues(event = {}, context = {}, deps = {}) {
  const nowMs = typeof deps.nowMs === 'number' ? deps.nowMs : Date.now();
  const nowIso = deps.nowIso || new Date(nowMs).toISOString();
  const staleDays = Number.isInteger(deps.staleDays) ? deps.staleDays : DEFAULT_STALE_DAYS;
  const cooldownHours = Number.isFinite(deps.cooldownHours) ? deps.cooldownHours : DEFAULT_COOLDOWN_HOURS;
  const dryRun = Boolean(deps.dryRun || event?.dryRun);
  const maxIssues = Number.isInteger(deps.maxIssues) ? deps.maxIssues : 25;

  const jql = `status = "In Progress" AND updated <= -${staleDays}d ORDER BY updated ASC`;
  const issues = await searchIssuesJql(
    jql,
    { maxResults: maxIssues, fields: ['summary', 'status', 'updated', 'priority', 'assignee'] },
    deps
  );

  const summary = {
    jobId: 'daily-stale-check',
    ranAt: nowIso,
    dryRun,
    jql,
    checked: issues.length,
    pinged: 0,
    skippedCooldown: 0,
    errors: 0,
    results: []
  };

  for (const issue of issues) {
    const issueKey = issue.key || issue.id;
    try {
      const meta = await getShowcaseMeta(issueKey, deps);
      if (isRecentlyStalePinged(meta, nowMs, cooldownHours)) {
        summary.skippedCooldown += 1;
        summary.results.push({
          issueKey,
          action: 'skipped_cooldown',
          lastStalePingAt: meta.lastStalePingAt
        });
        continue;
      }

      const commentText = `[ScriptForge Stale Check] This issue has remained In Progress without updates for more than ${staleDays} days. Please share a brief status update or flag any blockers.`;
      if (!dryRun) {
        await postIssueComment(issueKey, commentText, deps);
        await setShowcaseMeta(issueKey, { lastStalePingAt: nowIso }, { ...deps, currentMeta: meta });
      }

      summary.pinged += 1;
      summary.results.push({
        issueKey,
        action: dryRun ? 'would_ping' : 'pinged',
        lastStalePingAt: nowIso
      });
    } catch (err) {
      summary.errors += 1;
      summary.results.push({
        issueKey,
        action: 'error',
        error: err.message
      });
    }
  }

  // Run additional enabled custom scheduled jobs if not suppressed
  const customJobRuns = [];
  if (!deps.skipCustomJobs) {
    try {
      const jobs = await listScheduledJobs(deps);
      for (const job of jobs) {
        if (job.builtIn || !job.enabled) continue;
        const jobRes = await runSingleCustomJob(job, { dryRun, nowIso, nowMs }, deps);
        customJobRuns.push(jobRes);
      }
    } catch (err) {
      console.warn('[scheduled] custom jobs warning:', err.message);
    }
  }

  await recordModuleRun(
    'daily-stale-check',
    summary.errors > 0 ? 'warning' : 'success',
    `Checked ${summary.checked}, pinged ${summary.pinged}, skipped ${summary.skippedCooldown}${dryRun ? ' (dry-run)' : ''}`,
    deps
  );

  await appendAuditEntry(
    {
      module: 'daily-stale-check',
      action: dryRun ? 'stale_check_dry_run' : 'stale_check_run',
      status: summary.errors > 0 ? 'warning' : 'success',
      details: `Checked ${summary.checked} stale issue(s): pinged ${summary.pinged}, skipped ${summary.skippedCooldown} within ${cooldownHours}h cooldown.`
    },
    deps
  );

  return { ...summary, customJobRuns };
}

export async function runSingleCustomJob(job, { dryRun = false, nowIso = new Date().toISOString(), nowMs = Date.now() } = {}, deps = {}) {
  const issues = await searchIssuesJql(
    job.jql,
    { maxResults: 20, fields: ['summary', 'status', 'priority', 'updated'] },
    deps
  );

  let affected = 0;
  let skipped = 0;
  for (const issue of issues) {
    const issueKey = issue.key || issue.id;
    const meta = await getShowcaseMeta(issueKey, deps);
    if (isRecentlyStalePinged(meta, nowMs, job.cooldownHours || 24)) {
      skipped += 1;
      continue;
    }
    if (!dryRun) {
      if (job.actionType === 'add_label' && job.label) {
        await addIssueLabels(issueKey, [job.label], deps);
      } else {
        const msg = renderTemplate(
          job.commentTemplate ||
            '[ScriptForge Scheduled Job] Automated reminder for {{issue.key}}.',
          {
            days: job.staleDays || 5,
            'issue.key': issueKey,
            'issue.summary': issue?.fields?.summary || ''
          }
        );
        await postIssueComment(issueKey, msg, deps);
      }
      await setShowcaseMeta(issueKey, { lastStalePingAt: nowIso }, { ...deps, currentMeta: meta });
    }
    affected += 1;
  }

  return {
    jobId: job.id,
    name: job.name,
    matched: issues.length,
    affected,
    skipped,
    dryRun,
    ranAt: nowIso
  };
}
