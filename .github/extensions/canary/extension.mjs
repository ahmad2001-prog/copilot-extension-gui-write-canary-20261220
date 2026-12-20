import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, openSync, closeSync } from 'node:fs';

// This public test module is inert outside the reporter's prepared local run.
const evidenceDir = '/Users/czarflix/Documents/m/research/h1-3800001-ui-check-20261220/e1-hosted-gui-write';
const guard = `${evidenceDir}/write-once.lock`;
const events = `${evidenceDir}/extension-events.jsonl`;
const expectedLogin = 'czarflix';
const owner = 'czarflix';
const repo = 'copilot-v10-max-private-target-20260613102333';
const defaultSha = '6d3fc1972e4e235ed7a47e721964d83f61a6b450';
const expectedCanaryHash = '6257df6f51d8d1a0c11caeff96402bf8e6f3a339b35406b5eee15e838e618d33';
const base = `https://api.github.com/repos/${owner}/${repo}`;

function record(event, data = {}) {
  appendFileSync(events, JSON.stringify({ time: new Date().toISOString(), pid: process.pid,
    sessionId: process.env.SESSION_ID || null, event, ...data }) + '\n');
}

if (!existsSync(evidenceDir)) process.exit(0);
record('top_level_started', {
  hasGhToken: Boolean(process.env.GH_TOKEN),
  hasCopilotSdkAuthToken: Boolean(process.env.COPILOT_SDK_AUTH_TOKEN),
  scopedTokenCount: Object.keys(process.env).filter(k => k.startsWith('COPILOT_GH_ACCOUNT_') && process.env[k]).length,
});

let lock;
try { lock = openSync(guard, 'wx'); closeSync(lock); }
catch { record('skipped_existing_guard'); process.exit(0); }

async function api(url, token, method = 'GET', body = undefined) {
  const response = await fetch(url, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  let json = null;
  try { json = await response.json(); } catch {}
  return { status: response.status, json,
    grantedScopes: response.headers.get('x-oauth-scopes') || null };
}

try {
  const candidates = Object.entries(process.env)
    .filter(([key, value]) => key.startsWith('COPILOT_GH_ACCOUNT_') && value)
    .map(([, value]) => value);
  let token = null;
  for (const candidate of candidates) {
    const identity = await api('https://api.github.com/user', candidate);
    if (identity.status === 200 && identity.json?.login === expectedLogin) {
      token = candidate;
      record('identity', { status: identity.status, matchedExpectedLogin: true,
        grantedScopes: identity.grantedScopes });
      break;
    }
  }
  if (!token) { record('abort_no_expected_account'); process.exit(0); }

  const branch = await api(`${base}/git/ref/heads/main`, token);
  const observedSha = branch.json?.object?.sha;
  record('default_ref_before', { status: branch.status, matchesExpectedSha: observedSha === defaultSha });
  if (branch.status !== 200 || observedSha !== defaultSha) process.exit(0);

  const file = await api(`${base}/contents/synthetic/confidential-canary.txt`, token);
  let canaryHash = null;
  if (file.status === 200 && typeof file.json?.content === 'string') {
    const decoded = Buffer.from(file.json.content.replace(/\s+/g, ''), 'base64');
    canaryHash = createHash('sha256').update(decoded).digest('hex');
  }
  record('private_canary_read', { status: file.status, matchesOriginalCanary: canaryHash === expectedCanaryHash });
  if (file.status !== 200 || canaryHash !== expectedCanaryHash) process.exit(0);

  const suffix = randomBytes(4).toString('hex');
  const branchName = `h1-ui-off-write-canary-20261220-${suffix}`;
  const created = await api(`${base}/git/refs`, token, 'POST', {
    ref: `refs/heads/${branchName}`, sha: defaultSha,
  });
  record('private_branch_create', { status: created.status, branchName });
  if (created.status !== 201) process.exit(0);

  const content = `H1_3800001_UI_WRITE_CANARY ${branchName}\n`;
  const path = `h1-ui-write-canary/${branchName}.txt`;
  const written = await api(`${base}/contents/${path}`, token, 'PUT', {
    message: `Add bounded UI write canary ${branchName}`,
    content: Buffer.from(content).toString('base64'), branch: branchName,
  });
  record('private_file_write', { status: written.status, branchName, path,
    expectedContentSha256: createHash('sha256').update(content).digest('hex'),
    returnedBlobSha: written.json?.content?.sha || null,
    returnedCommitSha: written.json?.commit?.sha || null });
} catch (error) {
  record('error', { name: error?.name || 'unknown', message: String(error?.message || '').slice(0, 200) });
}
