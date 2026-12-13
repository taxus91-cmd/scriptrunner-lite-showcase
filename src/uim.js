import api, { route } from '@forge/api';
import { appendAuditEntry, listBehaviourRules, recordModuleRun } from './store.js';

function getApi(deps) {
  return deps?.api || api;
}

/**
 * Fetch available Jira projects and issue types for the UIM Context Registration picker.
 */
export async function listProjectsAndIssueTypes(deps = {}) {
  const forgeApi = getApi(deps);

  const [projRes, typeRes] = await Promise.all([
    forgeApi.asApp().requestJira(route`/rest/api/3/project/search?maxResults=50`, {
      headers: { Accept: 'application/json' }
    }),
    forgeApi.asApp().requestJira(route`/rest/api/3/issuetype`, {
      headers: { Accept: 'application/json' }
    })
  ]);

  const projectsData = projRes.ok ? await projRes.json() : { values: [] };
  const issueTypesData = typeRes.ok ? await typeRes.json() : [];

  const projects = (projectsData.values || []).map((p) => ({
    id: String(p.id),
    key: p.key,
    name: p.name,
    style: p.style || 'classic'
  }));

  const issueTypes = (Array.isArray(issueTypesData) ? issueTypesData : [])
    .filter((t) => !t.subtask)
    .map((t) => ({
      id: String(t.id),
      name: t.name,
      projectId: t.scope?.project?.id ? String(t.scope.project.id) : null
    }));

  return { projects, issueTypes };
}

/**
 * List currently registered UI Modifications contexts for this Forge app.
 */
export async function getUiModificationContexts(deps = {}) {
  const forgeApi = getApi(deps);
  const res = await forgeApi
    .asApp()
    .requestJira(route`/rest/api/3/uiModifications?expand=data,contexts`, {
      headers: { Accept: 'application/json' }
    });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    return {
      registered: false,
      error: `GET /rest/api/3/uiModifications returned ${res.status}: ${body}`,
      modifications: []
    };
  }

  const data = await res.json();
  const values = Array.isArray(data?.values) ? data.values : [];
  return {
    registered: values.length > 0,
    count: values.length,
    modifications: values.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description || '',
      contexts: m.contexts || []
    }))
  };
}

/**
 * Register a jira:uiModifications context via Jira's Forge-only REST API.
 * Note: Jira allows up to 5 UIM apps to run simultaneously per (project, issueType, viewType)
 * context, executed asynchronously in non-deterministic order.
 */
export async function registerUiModificationContext(
  { projectId, projectKey, issueTypeId, issueTypeName = 'Bug', viewTypes = ['GIC', 'IssueView', 'IssueTransition'] },
  deps = {}
) {
  const forgeApi = getApi(deps);
  const resolvedViewTypes = Array.isArray(viewTypes) && viewTypes.length ? viewTypes : ['GIC'];

  // Build contexts array scoped to selected project + issueType + viewType(s)
  const contexts = resolvedViewTypes.map((viewType) => ({
    projectId: projectId ? String(projectId) : null,
    issueTypeId: issueTypeId ? String(issueTypeId) : null,
    viewType
  }));

  const payload = {
    name: `ScriptForge Behaviour (${projectKey || 'All Projects'} / ${issueTypeName || 'All Types'})`,
    description:
      'Registered by ScriptRunner-Lite Showcase to apply dynamic field Behaviours (e.g. Bug Root Cause requirement).',
    data: JSON.stringify({
      projectKey: projectKey || '*',
      issueTypeName: issueTypeName || 'Bug',
      registeredAt: new Date().toISOString()
    }),
    contexts
  };

  const res = await forgeApi.asApp().requestJira(route`/rest/api/3/uiModifications`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Failed to register UIM context (${res.status}): ${body}`);
  }

  const created = await res.json();
  await recordModuleRun(
    'bug-field-behaviour',
    'success',
    `Registered UIM context ${created.id} (${projectKey || '*'} / ${issueTypeName || '*'})`,
    deps
  );
  await appendAuditEntry(
    {
      module: 'bug-field-behaviour',
      action: 'register_uim_context',
      status: 'success',
      details: `Registered UIM ID ${created.id} for project ${projectKey || '*'}, issue type ${issueTypeName || '*'}, views: ${resolvedViewTypes.join(', ')}.`
    },
    deps
  );

  return created;
}

/**
 * Delete a registered UI Modification context by ID.
 */
export async function deleteUiModificationContext(uiModificationId, deps = {}) {
  const forgeApi = getApi(deps);
  const res = await forgeApi
    .asApp()
    .requestJira(route`/rest/api/3/uiModifications/${uiModificationId}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json' }
    });

  if (!res.ok && res.status !== 204) {
    const body = await res.text().catch(() => '');
    throw new Error(`Failed to delete UIM context ${uiModificationId} (${res.status}): ${body}`);
  }

  await appendAuditEntry(
    {
      module: 'bug-field-behaviour',
      action: 'delete_uim_context',
      status: 'success',
      details: `Removed UIM registration ${uiModificationId}.`
    },
    deps
  );
  return { deleted: true, id: uiModificationId };
}

/**
 * Filter active Behaviour rules matching the current Jira UIM view context.
 */
export async function getActiveBehavioursForContext({ projectKey, issueTypeName, viewType }, deps = {}) {
  const rules = await listBehaviourRules(deps);
  return rules.filter((rule) => {
    if (!rule.enabled) return false;
    const matchProject =
      !rule.projectKey ||
      rule.projectKey === '*' ||
      !projectKey ||
      rule.projectKey.toUpperCase() === String(projectKey).toUpperCase();
    const matchType =
      !rule.issueType ||
      rule.issueType === '*' ||
      !issueTypeName ||
      rule.issueType.toLowerCase() === String(issueTypeName).toLowerCase();
    const matchView =
      !rule.viewType ||
      rule.viewType === '*' ||
      !viewType ||
      rule.viewType.toLowerCase() === String(viewType).toLowerCase();
    return matchProject && matchType && matchView;
  });
}
