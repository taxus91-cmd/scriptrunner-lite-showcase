import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { evaluateJiraExpression, runAdminPlaybook } from '../src/console.js';
import {
  handleResolveLinkedIssues,
  handleResolveStaleIssues,
  handleResolveSubtasksOf,
  parseDaysArg
} from '../src/jql.js';
import { handleIssueCreated, handleIssueUpdated } from '../src/listeners.js';
import { isAlreadyEscalated, isRecentlyStalePinged, normalizeMeta } from '../src/meta.js';
import { handleCheckStaleIssues } from '../src/scheduled.js';
import { deleteVaultSecret, interpolateVaultTokens, listVaultSecrets, saveVaultSecret } from '../src/vault.js';
import { handleTransitionPostFunction } from '../src/workflows.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * In-memory mock of @forge/kvs (including secret store).
 */
function createMockKvs() {
  const data = new Map();
  const secrets = new Map();
  return {
    data,
    secrets,
    async get(key) {
      return data.get(key);
    },
    async set(key, value) {
      data.set(key, structuredClone(value));
    },
    async delete(key) {
      data.delete(key);
    },
    async getSecret(key) {
      return secrets.get(key);
    },
    async setSecret(key, value) {
      secrets.set(key, value);
    },
    async deleteSecret(key) {
      secrets.delete(key);
    }
  };
}

/**
 * Create a programmable mock of @forge/api `asApp().requestJira(...)`.
 */
function createMockForgeApi(handler) {
  const calls = [];
  const mockApi = {
    asApp() {
      return {
        async requestJira(routeVal, options = {}) {
          const url = typeof routeVal === 'string' ? routeVal : routeVal?.value || String(routeVal);
          const method = (options.method || 'GET').toUpperCase();
          const parsedBody = options.body ? JSON.parse(options.body) : null;
          calls.push({ url, method, body: parsedBody });
          const response = await handler({ url, method, body: parsedBody });
          const status = response?.status ?? 200;
          return {
            status,
            ok: status >= 200 && status < 300,
            async json() {
              return response?.json ?? {};
            },
            async text() {
              return typeof response?.text === 'string' ? response.text : JSON.stringify(response?.json ?? {});
            }
          };
        }
      };
    }
  };
  return { api: mockApi, calls };
}

describe('showcase.meta helpers', () => {
  it('normalizes missing or partial metadata into the 4-field schema', () => {
    assert.deepEqual(normalizeMeta(null), {
      escalatedAt: null,
      closedAt: null,
      lastStalePingAt: null,
      rootCauseSummary: null
    });
    assert.deepEqual(normalizeMeta({ escalatedAt: '2026-12-13T10:00:00Z', rootCauseSummary: '  DB lock  ' }), {
      escalatedAt: '2026-12-13T10:00:00Z',
      closedAt: null,
      lastStalePingAt: null,
      rootCauseSummary: 'DB lock'
    });
  });

  it('detects escalation idempotency and 24h stale ping cooldown accurately', () => {
    assert.equal(isAlreadyEscalated({ escalatedAt: null }), false);
    assert.equal(isAlreadyEscalated({ escalatedAt: '2026-12-13T10:00:00Z' }), true);

    const now = Date.parse('2026-12-13T12:00:00Z');
    assert.equal(isRecentlyStalePinged({ lastStalePingAt: '2026-12-13T00:30:00Z' }, now, 24), true);
    assert.equal(isRecentlyStalePinged({ lastStalePingAt: '2026-12-12T11:59:59Z' }, now, 24), false);
    assert.equal(isRecentlyStalePinged({ lastStalePingAt: null }, now, 24), false);
  });
});

describe('Script Listener (high-priority-listener) & Automations', () => {
  it('escalates issue on transition to High priority, stamps escalatedAt, and posts comment', async () => {
    const kvs = createMockKvs();
    const { api, calls } = createMockForgeApi(({ url, method }) => {
      if (url.includes('/properties/showcase.meta') && method === 'GET') {
        return { status: 404 };
      }
      return { status: 200, json: { id: 'comment-1' } };
    });

    const event = {
      issue: {
        key: 'CORE-142',
        fields: { priority: { name: 'High' }, issuetype: { name: 'Bug' } }
      },
      changelog: {
        items: [{ field: 'priority', fromString: 'Medium', toString: 'High' }]
      }
    };

    const result = await handleIssueUpdated(event, {}, { api, kvs, nowIso: '2026-12-13T15:00:00.000Z' });
    assert.equal(result.escalation.escalated, true);
    assert.equal(result.escalation.meta.escalatedAt, '2026-12-13T15:00:00.000Z');

    const putMeta = calls.find((c) => c.method === 'PUT' && c.url.includes('/properties/showcase.meta'));
    const postComment = calls.find((c) => c.method === 'POST' && c.url.includes('/comment'));
    assert.ok(putMeta, 'Expected PUT to properties/showcase.meta');
    assert.ok(postComment, 'Expected POST to issue comment endpoint');
  });

  it('is idempotent and skips escalation when escalatedAt is already set', async () => {
    const kvs = createMockKvs();
    const { api, calls } = createMockForgeApi(({ url, method }) => {
      if (url.includes('/properties/showcase.meta') && method === 'GET') {
        return {
          status: 200,
          json: {
            key: 'showcase.meta',
            value: { escalatedAt: '2026-12-10T08:00:00.000Z', closedAt: null, lastStalePingAt: null, rootCauseSummary: null }
          }
        };
      }
      return { status: 200, json: {} };
    });

    const event = {
      issue: { key: 'CORE-142', fields: { priority: { name: 'Highest' } } },
      changelog: { items: [{ field: 'priority', fromString: 'High', toString: 'Highest' }] }
    };

    const result = await handleIssueUpdated(event, {}, { api, kvs, skipCustomRules: true });
    assert.equal(result.escalation.escalated, false);
    assert.equal(result.escalation.idempotentSkip, true);
    assert.equal(calls.filter((c) => c.method === 'PUT').length, 0);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  });

  it('runs custom issue-created automation rule to label new Bugs', async () => {
    const kvs = createMockKvs();
    const { api, calls } = createMockForgeApi(() => ({ status: 204 }));
    const event = {
      issue: {
        key: 'CORE-201',
        fields: { project: { key: 'CORE' }, issuetype: { name: 'Bug' }, priority: { name: 'Medium' }, status: { name: 'To Do' } }
      }
    };

    const result = await handleIssueCreated(event, {}, { api, kvs });
    assert.equal(result.executed.length, 1);
    assert.equal(result.executed[0].ruleId, 'auto-bug-triage-label');
    const labelCall = calls.find((c) => c.method === 'PUT' && c.url.includes('/rest/api/3/issue/CORE-201'));
    assert.deepEqual(labelCall.body, { update: { labels: [{ add: 'needs-root-cause' }] } });
  });
});

describe('Enhanced Search JQL Functions', () => {
  it('parses and clamps days argument safely (default 5, clamped 1..90)', () => {
    assert.equal(parseDaysArg('5'), 5);
    assert.equal(parseDaysArg('12d'), 12);
    assert.equal(parseDaysArg(' 30D '), 30);
    assert.equal(parseDaysArg('invalid'), 5);
    assert.equal(parseDaysArg(''), 5);
    assert.equal(parseDaysArg(null), 5);
    assert.equal(parseDaysArg('0'), 1);
    assert.equal(parseDaysArg('-10'), 1);
    assert.equal(parseDaysArg('365'), 90);
  });

  it('resolves showcaseStaleIssues for both "in" and "not in" operators', async () => {
    const kvs = createMockKvs();
    const { api } = createMockForgeApi(({ url }) => {
      if (url.includes('/rest/api/3/search/jql')) {
        return {
          status: 200,
          json: {
            issues: [
              { id: '10001', key: 'CORE-1' },
              { id: '10002', key: 'CORE-2' }
            ]
          }
        };
      }
      return { status: 200, json: {} };
    });

    const resIn = await handleResolveStaleIssues({ clause: { operator: 'in', arguments: ['7d'] } }, { api, kvs });
    assert.equal(resIn.jql, 'id in (10001, 10002)');
    assert.equal(resIn.meta.days, 7);

    const resNotIn = await handleResolveStaleIssues({ clause: { operator: 'not in', arguments: ['abc'] } }, { api, kvs });
    assert.equal(resNotIn.jql, 'id not in (10001, 10002)');
    assert.equal(resNotIn.meta.days, 5);
  });

  it('resolves linkedIssuesOfQuery and subtasksOfQuery', async () => {
    const { api } = createMockForgeApi(({ body }) => {
      if (body.fields?.includes('issuelinks')) {
        return {
          status: 200,
          json: {
            issues: [
              {
                id: '10010',
                fields: {
                  issuelinks: [{ outwardIssue: { id: '20001' } }, { inwardIssue: { id: '20002' } }]
                }
              }
            ]
          }
        };
      }
      return {
        status: 200,
        json: {
          issues: [{ id: '10010', fields: { subtasks: [{ id: '30001' }, { id: '30002' }] } }]
        }
      };
    });

    const linked = await handleResolveLinkedIssues({ clause: { operator: 'in', arguments: ['priority = Highest'] } }, { api });
    assert.equal(linked.jql, 'id in (20001, 20002)');

    const subs = await handleResolveSubtasksOf({ clause: { operator: 'in', arguments: ['project = OPS'] } }, { api });
    assert.equal(subs.jql, 'id in (30001, 30002)');
  });
});

describe('Scheduled Job (daily-stale-check)', () => {
  it('skips issues pinged within 24h and comments/stamps eligible stale issues', async () => {
    const kvs = createMockKvs();
    const nowMs = Date.parse('2026-12-13T15:00:00.000Z');
    const { api, calls } = createMockForgeApi(({ url, method }) => {
      if (url.includes('/rest/api/3/search/jql')) {
        return {
          status: 200,
          json: {
            issues: [
              { id: '1', key: 'OPS-1', fields: { summary: 'Recently pinged' } },
              { id: '2', key: 'OPS-2', fields: { summary: 'Needs ping' } }
            ]
          }
        };
      }
      if (url.includes('/issue/OPS-1/properties/showcase.meta') && method === 'GET') {
        return {
          status: 200,
          json: { value: { lastStalePingAt: '2026-12-13T10:00:00.000Z' } }
        };
      }
      if (url.includes('/issue/OPS-2/properties/showcase.meta') && method === 'GET') {
        return {
          status: 200,
          json: { value: { lastStalePingAt: '2026-12-10T10:00:00.000Z' } }
        };
      }
      return { status: 200, json: {} };
    });

    const summary = await handleCheckStaleIssues({}, {}, { api, kvs, nowMs, skipCustomJobs: true });
    assert.equal(summary.checked, 2);
    assert.equal(summary.skippedCooldown, 1);
    assert.equal(summary.pinged, 1);

    const commentedUrls = calls.filter((c) => c.method === 'POST' && c.url.includes('/comment')).map((c) => c.url);
    assert.equal(commentedUrls.length, 1);
    assert.ok(commentedUrls[0].includes('OPS-2'));
  });
});

describe('Workflow Post Function (stamp-closed-date)', () => {
  it('stamps closedAt into showcase.meta and handles errors without throwing', async () => {
    const kvs = createMockKvs();
    const { api, calls } = createMockForgeApi(({ method }) => {
      if (method === 'GET') return { status: 404 };
      return { status: 200, json: {} };
    });

    const okRes = await handleTransitionPostFunction(
      { issue: { key: 'MIG-9' }, transition: { transitionName: 'Done' } },
      {},
      { api, kvs, nowIso: '2026-12-13T16:00:00.000Z' }
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.meta.closedAt, '2026-12-13T16:00:00.000Z');
    assert.ok(calls.some((c) => c.method === 'PUT' && c.url.includes('MIG-9')));

    const failing = createMockForgeApi(() => ({ status: 500, text: 'Internal error' }));
    const errRes = await handleTransitionPostFunction(
      { issue: { key: 'MIG-10' } },
      {},
      { api: failing.api, kvs }
    );
    assert.equal(errRes.ok, false);
    assert.ok(errRes.error.includes('500'));
  });
});

describe('Secrets Vault & Script Console', () => {
  it('stores encrypted secrets via kvs.setSecret, never exposes plaintext in list, and interpolates server-side', async () => {
    const kvs = createMockKvs();
    const saved = await saveVaultSecret(
      { name: 'slack_hook', value: 'xoxb-super-secret-9988', description: 'Alerts' },
      { kvs }
    );
    assert.equal(saved.name, 'SLACK_HOOK');
    assert.equal(saved.maskedPreview, '••••••••9988');

    const listed = await listVaultSecrets({ kvs });
    assert.equal(listed.length, 1);
    assert.equal(JSON.stringify(listed).includes('super-secret'), false);

    const { resolved, missing } = await interpolateVaultTokens('Token={{vault.SLACK_HOOK}}', { kvs });
    assert.deepEqual(missing, []);
    assert.equal(resolved, 'Token=xoxb-super-secret-9988');

    await deleteVaultSecret('SLACK_HOOK', { kvs });
    assert.equal((await listVaultSecrets({ kvs })).length, 0);
  });

  it('evaluates Jira Expressions and dry-run Playbooks cleanly', async () => {
    const kvs = createMockKvs();
    const { api } = createMockForgeApi(({ url }) => {
      if (url.includes('/rest/api/3/expression/eval')) {
        return { status: 200, json: { value: true } };
      }
      if (url.includes('/rest/api/3/search/jql')) {
        return { status: 200, json: { issues: [{ id: '1', key: 'OPS-3', fields: { summary: 'Tenant setup' } }] } };
      }
      return { status: 200, json: {} };
    });

    const exprRes = await evaluateJiraExpression(
      { expression: 'issue.description != null', issueKey: 'OPS-3' },
      { api, kvs }
    );
    assert.equal(exprRes.ok, true);
    assert.equal(exprRes.value, true);

    const playRes = await runAdminPlaybook(
      {
        playbookJson: JSON.stringify({
          action: 'bulk_add_label',
          jql: 'project = OPS',
          label: 'audit-checked',
          dryRun: true
        })
      },
      { api, kvs }
    );
    assert.equal(playRes.ok, true);
    assert.equal(playRes.dryRun, true);
    assert.deepEqual(playRes.value.issueKeys, ['OPS-3']);
  });
});

describe('manifest.yml structural integrity', () => {
  it('declares unique module keys and all required showcase modules', () => {
    const manifestText = readFileSync(resolve(__dirname, '../manifest.yml'), 'utf8');
    const keyMatches = [...manifestText.matchAll(/^\s*-\s*key:\s*([^\s#]+)/gm)].map((m) => m[1]);
    assert.equal(keyMatches.length, new Set(keyMatches).size, `Duplicate keys in manifest.yml: ${keyMatches}`);

    for (const requiredKey of [
      'high-priority-listener',
      'bug-field-behaviour',
      'require-resolution-note',
      'require-assignee-condition',
      'stamp-closed-date',
      'daily-stale-check',
      'stale-issues-jql',
      'showcase-global-page',
      'showcase-admin-page',
      'showcase-issue-meta-panel'
    ]) {
      assert.ok(keyMatches.includes(requiredKey), `Missing required manifest key: ${requiredKey}`);
    }
  });

  it('exports callable Forge handlers and resolvers from src/index.js', async () => {
    const entry = await import('../src/index.js');
    for (const fnName of [
      'onIssueUpdated',
      'onIssueCreated',
      'onIssueCommented',
      'onTransitionPostFunction',
      'checkStaleIssues',
      'resolveStaleIssues',
      'resolveMetaIssues',
      'resolveLinkedIssues',
      'resolveSubtasksOf',
      'adminResolver',
      'issuePanelResolver',
      'uimResolver'
    ]) {
      assert.equal(typeof entry[fnName], 'function', `Expected export ${fnName} to be a function`);
    }
  });
});
