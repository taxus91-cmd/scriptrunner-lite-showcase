import { kvs } from '@forge/kvs';
import { appendAuditEntry } from './store.js';

const VAULT_INDEX_KEY = 'sf:vault_index';
const SECRET_PREFIX = 'sf:secret:';
const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{1,47}$/;

function getKvs(deps) {
  return deps?.kvs || kvs;
}

export function validateSecretName(name) {
  const normalized = String(name || '').trim().toUpperCase();
  if (!SECRET_NAME_RE.test(normalized)) {
    throw new Error(
      'Secret name must start with a letter and contain 2-48 uppercase letters, digits, or underscores (e.g. SLACK_WEBHOOK_TOKEN).'
    );
  }
  return normalized;
}

export function maskSecretValue(value) {
  const str = String(value || '');
  if (str.length >= 8) {
    return `••••••••${str.slice(-4)}`;
  }
  return '••••••••';
}

export async function listVaultSecrets(deps = {}) {
  const store = getKvs(deps);
  const index = (await store.get(VAULT_INDEX_KEY)) || [];
  return Array.isArray(index) ? index : [];
}

/**
 * Create or rotate an encrypted secret using Forge KVS Secret Storage (kvs.setSecret).
 * Secret plaintext is NEVER returned by listVaultSecrets or stored in the metadata index.
 */
export async function saveVaultSecret({ name, value, description = '', scope = 'all' }, deps = {}) {
  const store = getKvs(deps);
  const cleanName = validateSecretName(name);
  const secretVal = String(value ?? '');
  if (!secretVal) {
    throw new Error('Secret value cannot be empty.');
  }

  await store.setSecret(`${SECRET_PREFIX}${cleanName}`, secretVal);

  const index = await listVaultSecrets(deps);
  const now = new Date().toISOString();
  const existingIdx = index.findIndex((item) => item.name === cleanName);
  const record = {
    name: cleanName,
    description: String(description || '').trim(),
    scope: String(scope || 'all'),
    maskedPreview: maskSecretValue(secretVal),
    createdAt: existingIdx >= 0 ? index[existingIdx].createdAt : now,
    updatedAt: now,
    lastUsedAt: existingIdx >= 0 ? index[existingIdx].lastUsedAt : null
  };

  if (existingIdx >= 0) {
    index[existingIdx] = record;
  } else {
    index.unshift(record);
  }
  await store.set(VAULT_INDEX_KEY, index);

  await appendAuditEntry(
    {
      module: 'secrets-vault',
      action: existingIdx >= 0 ? 'rotate_secret' : 'create_secret',
      status: 'success',
      details: `${existingIdx >= 0 ? 'Rotated' : 'Stored'} encrypted secret ${cleanName} (scope: ${record.scope}).`
    },
    deps
  );

  return record;
}

export async function deleteVaultSecret(name, deps = {}) {
  const store = getKvs(deps);
  const cleanName = validateSecretName(name);
  await store.deleteSecret(`${SECRET_PREFIX}${cleanName}`);

  const index = await listVaultSecrets(deps);
  const filtered = index.filter((item) => item.name !== cleanName);
  await store.set(VAULT_INDEX_KEY, filtered);

  await appendAuditEntry(
    {
      module: 'secrets-vault',
      action: 'delete_secret',
      status: 'success',
      details: `Deleted encrypted secret ${cleanName}.`
    },
    deps
  );

  return { deleted: true, name: cleanName };
}

/**
 * Server-side ONLY secret retrieval for backend automation/console handlers.
 */
export async function resolveVaultSecret(name, deps = {}) {
  const store = getKvs(deps);
  const cleanName = validateSecretName(name);
  const value = await store.getSecret(`${SECRET_PREFIX}${cleanName}`);
  if (value === undefined || value === null) {
    return null;
  }

  // Touch lastUsedAt in metadata index (best effort)
  try {
    const index = await listVaultSecrets(deps);
    const target = index.find((item) => item.name === cleanName);
    if (target) {
      target.lastUsedAt = new Date().toISOString();
      await store.set(VAULT_INDEX_KEY, index);
    }
  } catch {
    // Non-fatal metadata update
  }

  return value;
}

/**
 * Resolve {{vault.SECRET_NAME}} placeholders strictly on the backend.
 */
export async function interpolateVaultTokens(input, deps = {}) {
  const text = String(input ?? '');
  const matches = [...text.matchAll(/\{\{\s*vault\.([A-Za-z][A-Za-z0-9_]{1,47})\s*\}\}/g)];
  if (!matches.length) return { resolved: text, missing: [] };

  let output = text;
  const missing = [];
  for (const match of matches) {
    const token = match[0];
    const secretName = match[1].toUpperCase();
    const secretVal = await resolveVaultSecret(secretName, deps);
    if (secretVal === null) {
      missing.push(secretName);
    } else {
      output = output.split(token).join(secretVal);
    }
  }
  return { resolved: output, missing };
}
