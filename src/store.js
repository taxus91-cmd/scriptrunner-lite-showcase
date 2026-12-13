import { kvs } from '@forge/kvs';

export const STORE_KEYS = {
  LISTENERS: 'sf:listeners',
  BEHAVIOURS: 'sf:behaviours',
  SCHEDULED_JOBS: 'sf:scheduled_jobs',
  CONSOLE_SNIPPETS: 'sf:console_snippets',
  POST_FUNCTION_CONFIG: 'sf:post_function_config',
  AUDIT_LOG: 'sf:audit_log',
  MODULE_RUNS: 'sf:module_runs'
};

export const DEFAULT_AUTOMATION_RULES = [
  {
    id: 'builtin-high-priority-escalation',
    name: 'High-Priority Escalation (Showcase)',
    builtIn: true,
    enabled: true,
    trigger: 'avi:jira:updated:issue',
    conditions: {
      projectKey: '*',
      issueType: '*',
      priorityIn: ['High', 'Highest']
    },
    actions: [
      {
        type: 'stamp_meta',
        field: 'escalatedAt',
        value: '{{now}}'
      },
      {
        type: 'comment',
        body: '[ScriptForge Escalation] Priority changed to {{issue.priority}}. Issue escalated and stamped in properties/showcase.meta.'
      }
    ]
  },
  {
    id: 'auto-bug-triage-label',
    name: 'Auto-Tag New Bugs for Triage',
    builtIn: false,
    enabled: true,
    trigger: 'avi:jira:created:issue',
    conditions: {
      projectKey: '*',
      issueType: 'Bug',
      priorityIn: []
    },
    actions: [
      {
        type: 'add_label',
        label: 'needs-root-cause'
      }
    ]
  },
  {
    id: 'comment-urgent-keyword',
    name: 'Flag Escalation Comments',
    builtIn: false,
    enabled: false,
    trigger: 'avi:jira:commented:issue',
    conditions: {
      projectKey: '*',
      issueType: '*',
      commentContains: '#escalate'
    },
    actions: [
      {
        type: 'add_label',
        label: 'escalated-by-comment'
      }
    ]
  }
];

export const DEFAULT_BEHAVIOUR_RULES = [
  {
    id: 'builtin-bug-root-cause',
    name: 'Require Root Cause / Description on Bugs',
    builtIn: true,
    enabled: true,
    projectKey: '*',
    issueType: 'Bug',
    viewType: 'GIC',
    fieldId: 'description',
    required: true,
    hidden: false,
    readOnly: false,
    fieldName: 'Root Cause / Description',
    helperText:
      'Required for Bugs: summarize reproduction steps, expected vs. actual behavior, and suspected root cause.',
    defaultValue: ''
  },
  {
    id: 'story-acceptance-criteria',
    name: 'Story Acceptance Criteria Prompt',
    builtIn: false,
    enabled: true,
    projectKey: '*',
    issueType: 'Story',
    viewType: 'GIC',
    fieldId: 'description',
    required: false,
    hidden: false,
    readOnly: false,
    fieldName: 'Description & Acceptance Criteria',
    helperText: 'Tip: Include Given / When / Then acceptance criteria for faster sprint refinement.',
    defaultValue: ''
  }
];

export const DEFAULT_SCHEDULED_JOBS = [
  {
    id: 'daily-stale-check',
    name: 'Daily Stale Issue Reminder',
    builtIn: true,
    enabled: true,
    interval: 'day',
    staleDays: 5,
    cooldownHours: 24,
    jql: 'status = "In Progress" AND updated <= -5d ORDER BY updated ASC',
    actionType: 'comment_and_stamp',
    commentTemplate:
      '[ScriptForge Stale Check] This issue has been In Progress without updates for more than {{days}} days. Please post a quick status update or flag blockers.'
  },
  {
    id: 'weekly-high-priority-audit',
    name: 'High-Priority Escalation Sweep',
    builtIn: false,
    enabled: false,
    interval: 'day',
    staleDays: 3,
    cooldownHours: 72,
    jql: 'priority in (High, Highest) AND statusCategory != Done AND updated <= -3d ORDER BY priority DESC',
    actionType: 'add_label',
    label: 'stale-high-priority'
  }
];

export const DEFAULT_CONSOLE_SNIPPETS = [
  {
    id: 'expr-resolution-note',
    name: 'Test Resolution Note Validator',
    mode: 'jira-expression',
    expression: 'issue.description != null && issue.description.plainText.length >= 10',
    description: 'Evaluates the exact Jira Expression used by the require-resolution-note workflow validator.'
  },
  {
    id: 'expr-meta-check',
    name: 'Inspect showcase.meta Property',
    mode: 'jira-expression',
    expression: "issue.properties['showcase.meta']",
    description: 'Reads the shared properties/showcase.meta JSON directly via Jira Expressions API.'
  },
  {
    id: 'playbook-stale-audit',
    name: 'Dry-Run Stale Issue Audit',
    mode: 'playbook',
    playbook: JSON.stringify(
      {
        action: 'search_and_inspect',
        jql: 'status = "In Progress" AND updated <= -5d ORDER BY updated ASC',
        maxResults: 10,
        includeMeta: true
      },
      null,
      2
    ),
    description: 'Finds stale In Progress issues and reads their showcase.meta timestamps without modifying data.'
  },
  {
    id: 'playbook-bulk-label',
    name: 'Bulk Label Matching Issues',
    mode: 'playbook',
    playbook: JSON.stringify(
      {
        action: 'bulk_add_label',
        jql: 'issuetype = Bug AND priority in (High, Highest) AND statusCategory != Done',
        label: 'priority-review',
        dryRun: true,
        maxResults: 10
      },
      null,
      2
    ),
    description: 'Safely previews (or applies when dryRun=false) a label across issues matching a JQL query.'
  }
];

export const DEFAULT_POST_FUNCTION_CONFIG = {
  stampClosedAt: true,
  postAuditComment: false,
  createFollowUpSubtask: false,
  followUpSummaryPrefix: 'Post-closure verification: '
};

function getKvs(deps) {
  return deps?.kvs || kvs;
}

export async function getOrSeed(key, defaultValue, deps = {}) {
  const store = getKvs(deps);
  try {
    const existing = await store.get(key);
    if (existing !== undefined && existing !== null) {
      return existing;
    }
  } catch (err) {
    console.warn(`[store] get(${key}) failed, using defaults:`, err.message);
  }
  return structuredClone(defaultValue);
}

export async function saveValue(key, value, deps = {}) {
  const store = getKvs(deps);
  await store.set(key, value);
  return value;
}

export async function listAutomationRules(deps = {}) {
  return getOrSeed(STORE_KEYS.LISTENERS, DEFAULT_AUTOMATION_RULES, deps);
}

export async function saveAutomationRules(rules, deps = {}) {
  return saveValue(STORE_KEYS.LISTENERS, rules, deps);
}

export async function listBehaviourRules(deps = {}) {
  return getOrSeed(STORE_KEYS.BEHAVIOURS, DEFAULT_BEHAVIOUR_RULES, deps);
}

export async function saveBehaviourRules(rules, deps = {}) {
  return saveValue(STORE_KEYS.BEHAVIOURS, rules, deps);
}

export async function listScheduledJobs(deps = {}) {
  return getOrSeed(STORE_KEYS.SCHEDULED_JOBS, DEFAULT_SCHEDULED_JOBS, deps);
}

export async function saveScheduledJobs(jobs, deps = {}) {
  return saveValue(STORE_KEYS.SCHEDULED_JOBS, jobs, deps);
}

export async function listConsoleSnippets(deps = {}) {
  return getOrSeed(STORE_KEYS.CONSOLE_SNIPPETS, DEFAULT_CONSOLE_SNIPPETS, deps);
}

export async function saveConsoleSnippets(snippets, deps = {}) {
  return saveValue(STORE_KEYS.CONSOLE_SNIPPETS, snippets, deps);
}

export async function getPostFunctionConfig(deps = {}) {
  return getOrSeed(STORE_KEYS.POST_FUNCTION_CONFIG, DEFAULT_POST_FUNCTION_CONFIG, deps);
}

export async function savePostFunctionConfig(config, deps = {}) {
  return saveValue(STORE_KEYS.POST_FUNCTION_CONFIG, { ...DEFAULT_POST_FUNCTION_CONFIG, ...config }, deps);
}

export async function getModuleRuns(deps = {}) {
  return getOrSeed(STORE_KEYS.MODULE_RUNS, {}, deps);
}

export async function recordModuleRun(moduleKey, status, summary, deps = {}) {
  try {
    const runs = await getModuleRuns(deps);
    runs[moduleKey] = {
      lastRunAt: new Date().toISOString(),
      status,
      summary: String(summary || '')
    };
    await saveValue(STORE_KEYS.MODULE_RUNS, runs, deps);
    return runs[moduleKey];
  } catch (err) {
    console.warn(`[store] recordModuleRun(${moduleKey}) skipped:`, err.message);
    return null;
  }
}

export async function getAuditLog(deps = {}) {
  return getOrSeed(STORE_KEYS.AUDIT_LOG, [], deps);
}

export async function appendAuditEntry(entry, deps = {}) {
  try {
    const logs = await getAuditLog(deps);
    const next = [
      {
        id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
        ...entry
      },
      ...logs
    ].slice(0, 50);
    await saveValue(STORE_KEYS.AUDIT_LOG, next, deps);
    return next[0];
  } catch (err) {
    console.warn('[store] appendAuditEntry skipped:', err.message);
    return null;
  }
}
