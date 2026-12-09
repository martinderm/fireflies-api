import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENDPOINT = 'https://api.fireflies.ai/graphql';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rawRoot = path.resolve(__dirname, '..', '..', '..');
const scriptRoot = path.basename(rawRoot) === '.agents' ? path.dirname(rawRoot) : rawRoot;

function uniquePaths(paths) {
  return [...new Set(paths.filter(Boolean).map((entry) => path.resolve(entry)))];
}

function collectAncestors(startPath) {
  if (!startPath) {
    return [];
  }

  const resolved = path.resolve(startPath);
  const ancestors = [];
  let current = resolved;

  while (true) {
    ancestors.push(current);
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return ancestors;
}

function looksLikeWorkspaceRoot(dirPath) {
  return [
    path.join(dirPath, 'settings.json'),
    path.join(dirPath, 'AGENTS.md'),
    path.join(dirPath, '.agents'),
    path.join(dirPath, 'secrets.json')
  ].some((candidate) => fs.existsSync(candidate));
}

function candidateWorkspaceRoots() {
  const envRoot = process.env.WORKSPACE_ROOT;
  const logicalPwd = process.env.PWD;
  const cwdAncestors = collectAncestors(process.cwd());
  const logicalPwdAncestors = collectAncestors(logicalPwd);
  const argvScriptRoot = process.argv[1]
    ? path.resolve(path.dirname(path.resolve(process.argv[1])), '..', '..', '..')
    : null;
  const derivedRoots = [
    envRoot,
    logicalPwd,
    process.cwd(),
    argvScriptRoot,
    scriptRoot
  ];

  const discovered = [];
  for (const candidate of uniquePaths([...derivedRoots, ...cwdAncestors, ...logicalPwdAncestors])) {
    if (looksLikeWorkspaceRoot(candidate)) {
      discovered.push(candidate);
    }
  }

  return uniquePaths(discovered);
}

export function resolveWorkspaceRoot() {
  const roots = candidateWorkspaceRoots();
  return roots[0] || scriptRoot;
}

const WORKSPACE_ROOT = resolveWorkspaceRoot();

function candidateSecretsPaths() {
  const workspaceCandidates = candidateWorkspaceRoots().flatMap((root) => [
    path.join(root, '.agents', 'secrets.json'),
    path.join(root, 'secrets.json')
  ]);

  return uniquePaths([
    ...workspaceCandidates,
    path.join(os.homedir(), '.openclaw', 'secrets.json')
  ]);
}

function hasFirefliesCredentials(document) {
  const accounts = document?.integrations?.fireflies?.accounts;
  return Boolean(accounts) && typeof accounts === 'object' && Object.keys(accounts).length > 0;
}

export function loadSecretsJson(candidatePaths = candidateSecretsPaths()) {
  const tried = [];
  let fallback;
  let hasFallback = false;

  for (const secretsPath of candidatePaths) {
    tried.push(secretsPath);
    if (!fs.existsSync(secretsPath)) {
      continue;
    }

    const raw = fs.readFileSync(secretsPath, 'utf8');
    const document = JSON.parse(raw);

    if (!hasFallback) {
      fallback = document;
      hasFallback = true;
    }

    if (hasFirefliesCredentials(document)) {
      return document;
    }
  }

  if (!hasFallback) {
    throw new Error(`missing_secrets_file:${tried.join('|')}`);
  }

  return fallback;
}

export function loadSettingsJson() {
  const candidates = uniquePaths(candidateWorkspaceRoots().map((root) => path.join(root, 'settings.json')));
  for (const settingsPath of candidates) {
    if (fs.existsSync(settingsPath)) {
      try {
        const raw = fs.readFileSync(settingsPath, 'utf8');
        return JSON.parse(raw);
      } catch {
        // ignore parsing errors
      }
    }
  }
  return {};
}

function resolveAccount(secrets, requestedAccount) {
  if (requestedAccount) {
    return requestedAccount;
  }

  const settings = loadSettingsJson();
  const settingsAccount = settings?.['fireflies-api']?.account || settings?.fireflies?.account;
  if (settingsAccount) {
    return settingsAccount;
  }

  const accounts = secrets?.integrations?.fireflies?.accounts;
  if (!accounts || typeof accounts !== 'object') {
    return null;
  }

  const firstAccount = Object.keys(accounts).find((key) => Boolean(key));
  return firstAccount ?? null;
}

export function loadApiKey(account) {
  const secrets = loadSecretsJson();
  const resolvedAccount = resolveAccount(secrets, account);
  if (!resolvedAccount) {
    throw new Error('missing_account_ref');
  }

  const apiKey = secrets?.integrations?.fireflies?.accounts?.[resolvedAccount]?.apiKey;

  if (!apiKey) {
    throw new Error(`missing_api_key:${resolvedAccount}`);
  }

  return apiKey;
}

export const DEFAULT_DELETE_TRANSCRIPT_MUTATION = `mutation DeleteTranscript($transcriptId: String!) {
  deleteTranscript(id: $transcriptId) {
    id
    title
    date
    duration
    organizer_email
  }
}`;

/**
 * Extract structured Fireflies error codes and rate-limit retry metadata from an error payload.
 */
export function extractFirefliesErrorDetails(error) {
  const errors = Array.isArray(error?.body?.errors) ? error.body.errors : [];
  const codes = [];
  const messages = [];
  let retryAfter = error?.body?.retryAfter ?? null;

  const pushCode = (candidate) => {
    if (typeof candidate === 'string' && candidate.trim() !== '' && !codes.includes(candidate)) {
      codes.push(candidate);
    }
  };

  pushCode(error?.body?.code);
  pushCode(error?.body?.error);

  for (const entry of errors) {
    if (!entry || typeof entry !== 'object') continue;
    pushCode(entry?.extensions?.code);
    pushCode(entry?.code);
    if (typeof entry.message === 'string' && entry.message.trim() !== '') {
      messages.push(entry.message);
    }
    if (retryAfter === null) {
      retryAfter = entry?.extensions?.retryAfter ?? entry?.retryAfter ?? null;
    }
  }

  return {
    status: error?.status ?? null,
    codes,
    messages,
    retryAfter
  };
}

function buildGraphQLError(message, status, body, fallbackKind = null) {
  const error = new Error(message);
  error.status = status;
  error.body = body;
  const details = extractFirefliesErrorDetails(error);
  if (details.codes.length > 0) {
    error.kind = details.codes[0];
  } else if (fallbackKind) {
    error.kind = fallbackKind;
  }
  if (details.retryAfter !== null) {
    error.retryAfter = details.retryAfter;
  }
  return error;
}

/**
 * Execute a Fireflies GraphQL query or mutation against the configured endpoint.
 */
export async function firefliesGraphQL({ query, variables = {}, account, fetchImpl = fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch_impl_invalid');
  }

  const apiKey = loadApiKey(account);

  const res = await fetchImpl(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({ query, variables })
  });

  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }

  if (!res.ok) {
    throw buildGraphQLError(
      `http_${res.status}`,
      res.status,
      body,
      res.status === 429 ? 'too_many_requests' : null
    );
  }

  if (body?.errors?.length) {
    throw buildGraphQLError('graphql_error', res.status, body);
  }

  return body?.data ?? {};
}

/**
 * Execute the Fireflies deleteTranscript GraphQL mutation for a non-empty transcript ID.
 */
export async function deleteTranscript({
  transcriptId,
  account,
  query = DEFAULT_DELETE_TRANSCRIPT_MUTATION,
  fetchImpl = fetch,
  graphql = firefliesGraphQL
} = {}) {
  if (typeof transcriptId !== 'string' || transcriptId.trim() === '') {
    const error = new Error('transcript_id_required');
    error.exitCode = 2;
    throw error;
  }

  const data = await graphql({
    query,
    variables: { transcriptId },
    account,
    fetchImpl
  });

  return data?.deleteTranscript ?? null;
}

export function printJson(obj) {
  process.stdout.write(`${JSON.stringify(obj, null, 2)}
`);
}

export function printError(error) {
  const payload = {
    ok: false,
    error: error?.message ?? 'unknown_error',
    kind: error?.kind ?? null,
    exit_code: error?.exitCode ?? null,
    recovery_required: error?.recoveryRequired === true,
    outcome_unknown: error?.outcomeUnknown === true,
    status: error?.status ?? null,
    body: error?.body ?? null
  };
  if (error?.retryAfter !== undefined && error?.retryAfter !== null) {
    payload.retry_after = error.retryAfter;
  }
  process.stderr.write(`${JSON.stringify(payload, null, 2)}
`);
}
