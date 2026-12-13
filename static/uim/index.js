import { invoke, view } from '@forge/bridge';
import { uiModificationsApi } from '@forge/jira-bridge';

/**
 * ScriptRunner-Lite Showcase — Behaviours (`jira:uiModifications`) client.
 *
 * Platform note: Jira Cloud allows up to 5 jira:uiModifications apps to run
 * simultaneously per (project, issueType, viewType) context, executed
 * asynchronously in non-deterministic order. Keep mutations idempotent and
 * avoid overwriting unrelated fields.
 */

const MANAGED_FIELD_IDS = ['description', 'summary', 'priority', 'labels', 'assignee'];

function applyFieldMutation(field, rule) {
  if (!field || !rule) return;

  if (rule.required && typeof field.setRequired === 'function') {
    field.setRequired(true);
  }
  if (typeof rule.hidden === 'boolean' && typeof field.setVisible === 'function') {
    field.setVisible(!rule.hidden);
  }
  if (typeof rule.readOnly === 'boolean' && typeof field.setReadOnly === 'function') {
    field.setReadOnly(rule.readOnly);
  }
  if (rule.fieldName && typeof field.setName === 'function') {
    field.setName(rule.fieldName);
  }
  if (rule.helperText && typeof field.setDescription === 'function') {
    field.setDescription(rule.helperText);
  }
  if (rule.defaultValue && typeof field.setValue === 'function') {
    const current = typeof field.getValue === 'function' ? field.getValue() : null;
    if (!current || (typeof current === 'string' && !current.trim())) {
      field.setValue(rule.defaultValue);
    }
  }
}

async function initBehaviours() {
  let context = {};
  try {
    context = (await view.getContext()) || {};
  } catch (err) {
    console.warn('[ScriptForge UIM] Failed to read view context:', err);
  }

  const ext = context?.extension || {};
  const projectKey = ext.project?.key || '';
  const issueTypeName = ext.issueType?.name || '';
  const viewType = ext.viewType || 'GIC';

  let dynamicRules = [];
  try {
    const response = await invoke('getBehaviourRulesForContext', {
      projectKey,
      issueTypeName,
      viewType
    });
    if (Array.isArray(response?.rules)) {
      dynamicRules = response.rules;
    }
  } catch (err) {
    console.warn('[ScriptForge UIM] Falling back to built-in Bug rule:', err);
  }

  const fieldIdsToRegister = [
    ...new Set([
      ...MANAGED_FIELD_IDS,
      ...dynamicRules.map((r) => r.fieldId).filter(Boolean)
    ])
  ];

  await uiModificationsApi.onInit(
    ({ api }) => {
      const isBug = String(issueTypeName).toLowerCase() === 'bug';

      // Built-in showcase rule: when issueType is Bug, make description/root-cause required
      // with a clear helper prompt; leave non-Bug default behavior untouched unless matched by a KVS rule.
      if (isBug) {
        const descriptionField = api.getFieldById('description');
        applyFieldMutation(descriptionField, {
          required: true,
          hidden: false,
          fieldName: 'Root Cause / Description',
          helperText:
            'Required for Bugs: summarize reproduction steps, expected vs. actual behavior, and suspected root cause.'
        });
      }

      // Apply any additional enabled KVS Behaviour rules matching (project, issueType, viewType)
      for (const rule of dynamicRules) {
        if (rule.id === 'builtin-bug-root-cause' && isBug) continue;
        const targetField = api.getFieldById(rule.fieldId);
        applyFieldMutation(targetField, rule);
      }
    },
    () => fieldIdsToRegister
  );
}

initBehaviours().catch((err) => {
  console.error('[ScriptForge UIM] Initialization error:', err);
});
