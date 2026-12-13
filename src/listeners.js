import {
  addIssueLabels,
  getShowcaseMeta,
  isAlreadyEscalated,
  postIssueComment,
  setShowcaseMeta
} from './meta.js';
import { appendAuditEntry, listAutomationRules, recordModuleRun } from './store.js';

const HIGH_PRIORITIES = new Set(['high', 'highest']);

/**
 * Render simple {{token}} template variables for comments/actions.
 */
export function renderTemplate(template, vars = {}) {
  return String(template || '').replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_, key) => {
    const val = vars[key];
    return val !== undefined && val !== null ? String(val) : '';
  });
}

/**
 * Determine whether an avi:jira:updated:issue event transitioned priority to High or Highest.
 */
export function didTransitionToHighPriority(event) {
  const priorityName = String(event?.issue?.fields?.priority?.name || '').trim();
  const isHighNow = HIGH_PRIORITIES.has(priorityName.toLowerCase());

  const items = event?.changelog?.items;
  if (Array.isArray(items) && items.length > 0) {
    const priorityChange = items.find(
      (item) => String(item?.field || '').toLowerCase() === 'priority'
    );
    if (!priorityChange) {
      return { triggered: false, priorityName, reason: 'priority_unchanged' };
    }
    const toString = String(priorityChange.toString || priorityName).trim();
    const fromString = String(priorityChange.fromString || '').trim();
    const toIsHigh = HIGH_PRIORITIES.has(toString.toLowerCase());
    const fromIsHigh = HIGH_PRIORITIES.has(fromString.toLowerCase());
    if (!toIsHigh) {
      return { triggered: false, priorityName: toString, reason: 'target_not_high' };
    }
    if (fromIsHigh && toString.toLowerCase() === fromString.toLowerCase()) {
      return { triggered: false, priorityName: toString, reason: 'same_priority' };
    }
    return { triggered: true, priorityName: toString, reason: 'changelog_priority_high' };
  }

  // Fallback when synthetic or minimal trigger payload has no changelog
  if (isHighNow) {
    return { triggered: true, priorityName, reason: 'field_priority_high' };
  }
  return { triggered: false, priorityName, reason: 'not_high' };
}

/**
 * Evaluate whether a custom automation rule matches an issue + optional comment text.
 */
export function matchesAutomationRule(rule, issue, { commentText = '' } = {}) {
  if (!rule || !rule.enabled) return false;
  const cond = rule.conditions || {};
  const projectKey = String(issue?.fields?.project?.key || issue?.key?.split('-')[0] || '');
  const issueType = String(issue?.fields?.issuetype?.name || '');
  const priority = String(issue?.fields?.priority?.name || '');
  const status = String(issue?.fields?.status?.name || '');

  if (cond.projectKey && cond.projectKey !== '*' && cond.projectKey.toUpperCase() !== projectKey.toUpperCase()) {
    return false;
  }
  if (cond.issueType && cond.issueType !== '*' && cond.issueType.toLowerCase() !== issueType.toLowerCase()) {
    return false;
  }
  if (Array.isArray(cond.priorityIn) && cond.priorityIn.length > 0) {
    const allowed = cond.priorityIn.map((p) => String(p).toLowerCase());
    if (!allowed.includes(priority.toLowerCase())) return false;
  }
  if (cond.status && cond.status !== '*' && cond.status.toLowerCase() !== status.toLowerCase()) {
    return false;
  }
  if (cond.commentContains && cond.commentContains.trim()) {
    if (!String(commentText || '').toLowerCase().includes(cond.commentContains.trim().toLowerCase())) {
      return false;
    }
  }
  return true;
}

/**
 * Execute a single automation rule's actions against an issue.
 */
export async function executeAutomationRule(rule, issue, { dryRun = false, nowIso } = {}, deps = {}) {
  const issueKey = issue?.key || issue?.id;
  if (!issueKey) return { ruleId: rule.id, executed: false, reason: 'missing_issue_key', actions: [] };

  const timestamp = nowIso || new Date().toISOString();
  const templateVars = {
    now: timestamp,
    'issue.key': issueKey,
    'issue.summary': issue?.fields?.summary || '',
    'issue.priority': issue?.fields?.priority?.name || 'Unknown',
    'issue.status': issue?.fields?.status?.name || 'Unknown',
    'issue.issueType': issue?.fields?.issuetype?.name || 'Unknown'
  };

  const results = [];
  for (const action of rule.actions || []) {
    if (action.type === 'comment') {
      const rendered = renderTemplate(action.body, templateVars);
      if (!dryRun) {
        await postIssueComment(issueKey, rendered, deps);
      }
      results.push({ type: 'comment', dryRun, preview: rendered });
    } else if (action.type === 'add_label') {
      const label = renderTemplate(action.label, templateVars).trim();
      if (label && !dryRun) {
        await addIssueLabels(issueKey, [label], deps);
      }
      results.push({ type: 'add_label', dryRun, label });
    } else if (action.type === 'stamp_meta') {
      const field = action.field;
      const val = renderTemplate(action.value || '{{now}}', templateVars);
      if (field && !dryRun) {
        await setShowcaseMeta(issueKey, { [field]: val }, deps);
      }
      results.push({ type: 'stamp_meta', dryRun, field, value: val });
    }
  }

  return { ruleId: rule.id, ruleName: rule.name, issueKey, executed: true, dryRun, actions: results };
}

/**
 * Core showcase listener (`high-priority-listener`) + custom updated-issue automation rules.
 */
export async function handleIssueUpdated(event, context, deps = {}) {
  const issue = event?.issue;
  const issueKey = issue?.key || issue?.id;
  if (!issueKey) {
    return { status: 'skipped', reason: 'missing_issue_key' };
  }

  const nowIso = deps.nowIso || new Date().toISOString();
  const priorityCheck = didTransitionToHighPriority(event);
  let escalationResult = { escalated: false, reason: priorityCheck.reason };

  if (priorityCheck.triggered) {
    const meta = await getShowcaseMeta(issueKey, deps);
    if (isAlreadyEscalated(meta)) {
      escalationResult = {
        escalated: false,
        idempotentSkip: true,
        reason: 'already_escalated',
        escalatedAt: meta.escalatedAt
      };
    } else {
      const updatedMeta = await setShowcaseMeta(
        issueKey,
        { escalatedAt: nowIso },
        { ...deps, currentMeta: meta }
      );
      const commentText = `[ScriptForge Escalation] Priority escalated to ${priorityCheck.priorityName}. Recorded escalatedAt=${nowIso} in properties/showcase.meta.`;
      await postIssueComment(issueKey, commentText, deps);
      escalationResult = {
        escalated: true,
        priority: priorityCheck.priorityName,
        meta: updatedMeta
      };

      await recordModuleRun(
        'high-priority-listener',
        'success',
        `Escalated ${issueKey} (${priorityCheck.priorityName})`,
        deps
      );
      await appendAuditEntry(
        {
          module: 'high-priority-listener',
          issueKey,
          action: 'escalate_priority',
          status: 'success',
          details: `Priority changed to ${priorityCheck.priorityName}; stamped escalatedAt and posted escalation comment.`
        },
        deps
      );
    }
  }

  // Evaluate any additional custom automation rules for avi:jira:updated:issue
  const customResults = [];
  if (!deps.skipCustomRules) {
    try {
      const rules = await listAutomationRules(deps);
      for (const rule of rules) {
        if (rule.builtIn || rule.trigger !== 'avi:jira:updated:issue') continue;
        if (matchesAutomationRule(rule, issue)) {
          const res = await executeAutomationRule(rule, issue, { nowIso }, deps);
          customResults.push(res);
          await appendAuditEntry(
            {
              module: 'automation-engine',
              issueKey,
              action: rule.name,
              status: 'success',
              details: `Executed ${res.actions.length} action(s) for rule "${rule.name}".`
            },
            deps
          );
        }
      }
    } catch (err) {
      console.error('[listeners] custom updated rules error:', err);
    }
  }

  return {
    issueKey,
    escalation: escalationResult,
    customRulesExecuted: customResults
  };
}

/**
 * Custom Automation Listener for avi:jira:created:issue.
 */
export async function handleIssueCreated(event, context, deps = {}) {
  const issue = event?.issue;
  const issueKey = issue?.key || issue?.id;
  if (!issueKey) return { status: 'skipped', reason: 'missing_issue_key' };

  const rules = await listAutomationRules(deps);
  const executed = [];
  for (const rule of rules) {
    if (rule.trigger !== 'avi:jira:created:issue') continue;
    if (matchesAutomationRule(rule, issue)) {
      const res = await executeAutomationRule(rule, issue, {}, deps);
      executed.push(res);
      await appendAuditEntry(
        {
          module: 'issue-created-automation-listener',
          issueKey,
          action: rule.name,
          status: 'success',
          details: `Executed creation rule "${rule.name}" (${res.actions.length} action(s)).`
        },
        deps
      );
    }
  }

  if (executed.length > 0) {
    await recordModuleRun(
      'issue-created-automation-listener',
      'success',
      `Ran ${executed.length} rule(s) on ${issueKey}`,
      deps
    );
  }
  return { issueKey, executed };
}

/**
 * Custom Automation Listener for avi:jira:commented:issue.
 */
export async function handleIssueCommented(event, context, deps = {}) {
  const issue = event?.issue;
  const issueKey = issue?.key || issue?.id;
  if (!issueKey) return { status: 'skipped', reason: 'missing_issue_key' };

  // Extract plain text from ADF or string comment body
  const rawBody = event?.comment?.body;
  const commentText =
    typeof rawBody === 'string'
      ? rawBody
      : JSON.stringify(rawBody || '');

  const rules = await listAutomationRules(deps);
  const executed = [];
  for (const rule of rules) {
    if (rule.trigger !== 'avi:jira:commented:issue') continue;
    if (matchesAutomationRule(rule, issue, { commentText })) {
      const res = await executeAutomationRule(rule, issue, {}, deps);
      executed.push(res);
      await appendAuditEntry(
        {
          module: 'issue-commented-automation-listener',
          issueKey,
          action: rule.name,
          status: 'success',
          details: `Executed comment rule "${rule.name}".`
        },
        deps
      );
    }
  }

  if (executed.length > 0) {
    await recordModuleRun(
      'issue-commented-automation-listener',
      'success',
      `Ran ${executed.length} rule(s) on ${issueKey}`,
      deps
    );
  }
  return { issueKey, executed };
}
