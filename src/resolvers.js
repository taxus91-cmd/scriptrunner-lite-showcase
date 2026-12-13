import api, { route } from '@forge/api';
import ResolverPkg from '@forge/resolver';

// Handle CJS/ESM interop cleanly under Forge's bundler when package.json uses "type": "module"
const Resolver = typeof ResolverPkg === 'function' ? ResolverPkg : ResolverPkg?.default;
import { evaluateJiraExpression, runAdminPlaybook } from './console.js';
import { previewStaleIssuesJql } from './jql.js';
import { executeAutomationRule } from './listeners.js';
import { getShowcaseMeta, setShowcaseMeta } from './meta.js';
import { handleCheckStaleIssues, runSingleCustomJob } from './scheduled.js';
import {
  getAuditLog,
  getModuleRuns,
  getPostFunctionConfig,
  listAutomationRules,
  listBehaviourRules,
  listConsoleSnippets,
  listScheduledJobs,
  saveAutomationRules,
  saveBehaviourRules,
  saveConsoleSnippets,
  savePostFunctionConfig,
  saveScheduledJobs
} from './store.js';
import {
  deleteUiModificationContext,
  getActiveBehavioursForContext,
  getUiModificationContexts,
  listProjectsAndIssueTypes,
  registerUiModificationContext
} from './uim.js';
import { deleteVaultSecret, listVaultSecrets, saveVaultSecret } from './vault.js';

export const MODULE_INVENTORY = [
  {
    key: 'high-priority-listener',
    category: 'Script Listener',
    forgeModule: 'trigger',
    trigger: 'avi:jira:updated:issue',
    description: 'Idempotently escalates issues transitioning to High/Highest and stamps showcase.meta.escalatedAt.'
  },
  {
    key: 'bug-field-behaviour',
    category: 'Behaviours (UIM)',
    forgeModule: 'jira:uiModifications',
    trigger: 'GIC / IssueView / Transition',
    description: 'Requires Root Cause / Description on Bugs and applies configurable KVS field rules.'
  },
  {
    key: 'require-resolution-note',
    category: 'Workflow Validator',
    forgeModule: 'jira:workflowValidator',
    trigger: 'Jira Expression',
    description: 'Blocks transition unless description plainText length >= 10 characters.'
  },
  {
    key: 'require-assignee-condition',
    category: 'Workflow Condition',
    forgeModule: 'jira:workflowCondition',
    trigger: 'Jira Expression',
    description: 'Hides/blocks transition unless issue.assignee != null.'
  },
  {
    key: 'stamp-closed-date',
    category: 'Workflow Post Function',
    forgeModule: 'jira:workflowPostFunction',
    trigger: 'Post-transition async',
    description: 'Stamps closedAt into properties/showcase.meta asynchronously after commit.'
  },
  {
    key: 'daily-stale-check',
    category: 'Scheduled Job',
    forgeModule: 'scheduledTrigger',
    trigger: 'interval: day',
    description: 'Pings In Progress issues untouched for >5 days (24h cooldown via lastStalePingAt).'
  },
  {
    key: 'stale-issues-jql',
    category: 'Enhanced Search (JQL)',
    forgeModule: 'jira:jqlFunction',
    trigger: 'showcaseStaleIssues(days)',
    description: 'Custom JQL functions: showcaseStaleIssues, issuesWithShowcaseMeta, linkedIssuesOfQuery, subtasksOfQuery.'
  },
  {
    key: 'showcase-admin-page',
    category: 'Console & Secrets Vault',
    forgeModule: 'jira:adminPage + @forge/kvs',
    trigger: 'Admin UI / Encrypted KVS',
    description: 'Interactive Jira Expression & Playbook Console plus encrypted Secrets Vault (kvs.setSecret).'
  }
];

function createAdminResolver() {
  const resolver = new Resolver();

  resolver.define('getDashboardState', async () => {
    const [
      uimStatus,
      jiraCatalog,
      moduleRuns,
      auditLog,
      automationRules,
      behaviourRules,
      scheduledJobs,
      consoleSnippets,
      vaultSecrets,
      postFunctionConfig
    ] = await Promise.all([
      getUiModificationContexts(),
      listProjectsAndIssueTypes(),
      getModuleRuns(),
      getAuditLog(),
      listAutomationRules(),
      listBehaviourRules(),
      listScheduledJobs(),
      listConsoleSnippets(),
      listVaultSecrets(),
      getPostFunctionConfig()
    ]);

    const modules = MODULE_INVENTORY.map((mod) => ({
      ...mod,
      lastRun: moduleRuns[mod.key] || null
    }));

    return {
      modules,
      uimStatus,
      projects: jiraCatalog.projects,
      issueTypes: jiraCatalog.issueTypes,
      auditLog: auditLog.slice(0, 25),
      automationRules,
      behaviourRules,
      scheduledJobs,
      consoleSnippets,
      vaultSecrets,
      postFunctionConfig
    };
  });

  // UIM context management
  resolver.define('registerUimContext', async ({ payload }) => {
    const created = await registerUiModificationContext(payload || {});
    const uimStatus = await getUiModificationContexts();
    return { created, uimStatus };
  });

  resolver.define('deleteUimContext', async ({ payload }) => {
    await deleteUiModificationContext(payload?.id);
    const uimStatus = await getUiModificationContexts();
    return { uimStatus };
  });

  // Scheduled jobs
  resolver.define('runStaleCheckNow', async ({ payload }) => {
    return handleCheckStaleIssues({}, {}, { dryRun: Boolean(payload?.dryRun) });
  });

  resolver.define('saveScheduledJob', async ({ payload }) => {
    const jobs = await listScheduledJobs();
    const job = payload?.job;
    if (!job?.name || !job?.jql) throw new Error('Scheduled job requires name and JQL.');
    const id = job.id || `job-${Date.now()}`;
    const idx = jobs.findIndex((j) => j.id === id);
    const record = { ...job, id };
    if (idx >= 0) jobs[idx] = record;
    else jobs.push(record);
    await saveScheduledJobs(jobs);
    return { jobs };
  });

  resolver.define('toggleScheduledJob', async ({ payload }) => {
    const jobs = await listScheduledJobs();
    const target = jobs.find((j) => j.id === payload?.id);
    if (target) target.enabled = !target.enabled;
    await saveScheduledJobs(jobs);
    return { jobs };
  });

  resolver.define('runCustomScheduledJob', async ({ payload }) => {
    const jobs = await listScheduledJobs();
    const target = jobs.find((j) => j.id === payload?.id);
    if (!target) throw new Error('Scheduled job not found.');
    if (target.id === 'daily-stale-check') {
      return handleCheckStaleIssues({}, {}, { dryRun: Boolean(payload?.dryRun), staleDays: target.staleDays });
    }
    return runSingleCustomJob(target, { dryRun: Boolean(payload?.dryRun) });
  });

  // Enhanced Search JQL Preview
  resolver.define('previewJql', async ({ payload }) => {
    return previewStaleIssuesJql(payload?.days ?? '5');
  });

  // Automation Rules & Listeners
  resolver.define('saveAutomationRule', async ({ payload }) => {
    const rules = await listAutomationRules();
    const rule = payload?.rule;
    if (!rule?.name || !rule?.trigger) throw new Error('Rule requires name and trigger.');
    const id = rule.id || `rule-${Date.now()}`;
    const idx = rules.findIndex((r) => r.id === id);
    const record = { ...rule, id, builtIn: idx >= 0 ? rules[idx].builtIn : false };
    if (idx >= 0) rules[idx] = record;
    else rules.push(record);
    await saveAutomationRules(rules);
    return { automationRules: rules };
  });

  resolver.define('toggleAutomationRule', async ({ payload }) => {
    const rules = await listAutomationRules();
    const target = rules.find((r) => r.id === payload?.id);
    if (target) target.enabled = !target.enabled;
    await saveAutomationRules(rules);
    return { automationRules: rules };
  });

  resolver.define('deleteAutomationRule', async ({ payload }) => {
    const rules = await listAutomationRules();
    const filtered = rules.filter((r) => r.id !== payload?.id || r.builtIn);
    await saveAutomationRules(filtered);
    return { automationRules: filtered };
  });

  resolver.define('testAutomationRule', async ({ payload }) => {
    const { ruleId, issueKey, dryRun = true } = payload || {};
    const rules = await listAutomationRules();
    const rule = rules.find((r) => r.id === ruleId);
    if (!rule) throw new Error('Rule not found.');
    if (!issueKey) throw new Error('Provide an issue key (e.g. OPS-3) to test.');
    const res = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,status,priority,issuetype,project`, {
        headers: { Accept: 'application/json' }
      });
    if (!res.ok) throw new Error(`Could not load issue ${issueKey} (${res.status}).`);
    const issue = await res.json();
    return executeAutomationRule(rule, issue, { dryRun });
  });

  // Behaviour Rules
  resolver.define('saveBehaviourRule', async ({ payload }) => {
    const rules = await listBehaviourRules();
    const rule = payload?.rule;
    if (!rule?.name || !rule?.fieldId) throw new Error('Behaviour rule requires name and fieldId.');
    const id = rule.id || `beh-${Date.now()}`;
    const idx = rules.findIndex((r) => r.id === id);
    const record = { ...rule, id, builtIn: idx >= 0 ? rules[idx].builtIn : false };
    if (idx >= 0) rules[idx] = record;
    else rules.push(record);
    await saveBehaviourRules(rules);
    return { behaviourRules: rules };
  });

  resolver.define('toggleBehaviourRule', async ({ payload }) => {
    const rules = await listBehaviourRules();
    const target = rules.find((r) => r.id === payload?.id);
    if (target) target.enabled = !target.enabled;
    await saveBehaviourRules(rules);
    return { behaviourRules: rules };
  });

  resolver.define('deleteBehaviourRule', async ({ payload }) => {
    const rules = await listBehaviourRules();
    const filtered = rules.filter((r) => r.id !== payload?.id || r.builtIn);
    await saveBehaviourRules(filtered);
    return { behaviourRules: filtered };
  });

  // Workflow Post Function Config
  resolver.define('savePostFunctionConfig', async ({ payload }) => {
    const updated = await savePostFunctionConfig(payload || {});
    return { postFunctionConfig: updated };
  });

  // Script Console
  resolver.define('evalJiraExpression', async ({ payload }) => {
    return evaluateJiraExpression(payload || {});
  });

  resolver.define('runPlaybook', async ({ payload }) => {
    return runAdminPlaybook(payload || {});
  });

  resolver.define('saveConsoleSnippet', async ({ payload }) => {
    const snippets = await listConsoleSnippets();
    const snippet = payload?.snippet;
    if (!snippet?.name) throw new Error('Snippet name is required.');
    const id = snippet.id || `snip-${Date.now()}`;
    const idx = snippets.findIndex((s) => s.id === id);
    const record = { ...snippet, id };
    if (idx >= 0) snippets[idx] = record;
    else snippets.unshift(record);
    await saveConsoleSnippets(snippets);
    return { consoleSnippets: snippets };
  });

  // Secrets Vault
  resolver.define('saveVaultSecret', async ({ payload }) => {
    const saved = await saveVaultSecret(payload || {});
    const vaultSecrets = await listVaultSecrets();
    return { saved, vaultSecrets };
  });

  resolver.define('deleteVaultSecret', async ({ payload }) => {
    await deleteVaultSecret(payload?.name);
    const vaultSecrets = await listVaultSecrets();
    return { vaultSecrets };
  });

  return resolver.getDefinitions();
}

function createIssuePanelResolver() {
  const resolver = new Resolver();

  resolver.define('getIssueInspectorData', async ({ context }) => {
    const issueKey = context?.extension?.issue?.key;
    if (!issueKey) {
      return { error: 'No issue context available.' };
    }

    const [meta, issueRes, auditLog] = await Promise.all([
      getShowcaseMeta(issueKey),
      api
        .asApp()
        .requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description,status,priority,issuetype,assignee`, {
          headers: { Accept: 'application/json' }
        }),
      getAuditLog()
    ]);

    const issue = issueRes.ok ? await issueRes.json() : null;
    const descNode = issue?.fields?.description;
    const descPlainText = extractPlainTextFromAdf(descNode);
    const resolutionNoteValid = descPlainText.trim().length >= 10;
    const hasAssignee = Boolean(issue?.fields?.assignee);

    return {
      issueKey,
      issueType: issue?.fields?.issuetype?.name || 'Task',
      priority: issue?.fields?.priority?.name || 'Medium',
      status: issue?.fields?.status?.name || 'Unknown',
      meta,
      validators: {
        requireResolutionNote: {
          passed: resolutionNoteValid,
          currentLength: descPlainText.trim().length,
          requiredLength: 10
        },
        requireAssigneeCondition: {
          passed: hasAssignee,
          assignee: issue?.fields?.assignee?.displayName || null
        }
      },
      recentEvents: auditLog.filter((e) => e.issueKey === issueKey).slice(0, 10)
    };
  });

  resolver.define('updateRootCauseSummary', async ({ payload, context }) => {
    const issueKey = context?.extension?.issue?.key;
    if (!issueKey) throw new Error('No issue context available.');
    const summary = String(payload?.rootCauseSummary || '').trim();
    const updatedMeta = await setShowcaseMeta(issueKey, { rootCauseSummary: summary || null });
    return { meta: updatedMeta };
  });

  return resolver.getDefinitions();
}

function createUimResolver() {
  const resolver = new Resolver();

  resolver.define('getBehaviourRulesForContext', async ({ payload }) => {
    const rules = await getActiveBehavioursForContext(payload || {});
    return { rules };
  });

  return resolver.getDefinitions();
}

function extractPlainTextFromAdf(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.content)) {
    return node.content.map(extractPlainTextFromAdf).join(' ');
  }
  return '';
}

export const adminResolver = createAdminResolver();
export const issuePanelResolver = createIssuePanelResolver();
export const uimResolver = createUimResolver();
