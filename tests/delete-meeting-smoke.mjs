import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  deleteTranscript,
  extractFirefliesErrorDetails,
  firefliesGraphQL
} from '../scripts/_fireflies-client.mjs';
import {
  DELETE_TRANSCRIPT_FIELDS,
  buildDeleteTranscriptMutation,
  buildDeleteTranscriptPreviewQuery,
  extractDeleteMeetingMetadata,
  parseDeleteMeetingArgs,
  validateDeleteMeetingArgs
} from '../scripts/_fireflies-meetings.mjs';
import { isDirectRun, runDeleteMeeting } from '../scripts/delete-meeting.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DELETE_SCRIPT = path.join(REPO_ROOT, 'scripts', 'delete-meeting.mjs');

function createWorkspaceWithSecret(t) {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fireflies-delete-'));
  t.after(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));
  const agentsDir = path.join(workspaceRoot, '.agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentsDir, 'secrets.json'),
    JSON.stringify({
      integrations: {
        fireflies: {
          accounts: {
            'test@example.com': { apiKey: 'test-fireflies-api-key' }
          }
        }
      }
    }),
    'utf8'
  );
  return workspaceRoot;
}

const SAMPLE_MEETING = {
  id: '01M3PBHZZ610X593KYNF763Y40',
  title: 'Test Meeting To Delete',
  date: 1759156200000,
  dateString: '2026-09-29T14:30:00.000Z',
  duration: 25,
  organizer_email: 'organizer@example.com',
  host_email: 'host@example.com',
  transcript_url: 'https://app.fireflies.ai/view/Test::01M3PBHZZ610X593KYNF763Y40',
  channels: [
    { id: 'ch-1', title: 'MM-Support' },
    { id: 'ch-2', title: 'Backup' }
  ]
};

test('query & mutation builders: include safe fields and exclude paid-plan fields', () => {
  const previewQuery = buildDeleteTranscriptPreviewQuery();
  const mutation = buildDeleteTranscriptMutation();

  assert.match(previewQuery, /query TranscriptDeletePreview\(\$transcriptId: String!\)/);
  assert.match(previewQuery, /transcript\(id: \$transcriptId\)/);
  assert.match(mutation, /mutation DeleteTranscript\(\$transcriptId: String!\)/);
  assert.match(mutation, /deleteTranscript\(id: \$transcriptId\)/);

  for (const field of ['id', 'title', 'date', 'dateString', 'duration', 'organizer_email', 'host_email', 'transcript_url', 'channels']) {
    assert.ok(DELETE_TRANSCRIPT_FIELDS.includes(field), `DELETE_TRANSCRIPT_FIELDS includes ${field}`);
  }
  for (const paidField of ['audio_url', 'video_url', 'analytics']) {
    assert.ok(!DELETE_TRANSCRIPT_FIELDS.includes(paidField), `DELETE_TRANSCRIPT_FIELDS excludes paid field ${paidField}`);
  }
});

test('extractDeleteMeetingMetadata: normalizes title, dateString, duration and primary channel', () => {
  const meta = extractDeleteMeetingMetadata(SAMPLE_MEETING);
  assert.equal(meta.id, SAMPLE_MEETING.id);
  assert.equal(meta.title, 'Test Meeting To Delete');
  assert.equal(meta.dateString, '2026-09-29T14:30:00.000Z');
  assert.equal(meta.duration, 25);
  assert.equal(meta.channel, 'MM-Support');
  assert.deepEqual(meta.channels, [
    { id: 'ch-1', title: 'MM-Support' },
    { id: 'ch-2', title: 'Backup' }
  ]);

  assert.equal(extractDeleteMeetingMetadata(null), null);
  assert.equal(extractDeleteMeetingMetadata([]), null);
  assert.equal(extractDeleteMeetingMetadata({ id: 'x', channels: [] }).channel, null);
});

test('parse & validate args: enforces usage, opaque id rules, and conflicting flags', () => {
  const parsed = parseDeleteMeetingArgs(['abc 123/part', '--dry-run', '--check', '--account', 'test@example.com']);
  assert.equal(parsed.transcriptId, 'abc 123/part');
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.check, true);
  assert.equal(parsed.yes, false);
  assert.equal(parsed.account, 'test@example.com');
  assert.doesNotThrow(() => validateDeleteMeetingArgs(parsed));

  assert.throws(
    () => validateDeleteMeetingArgs(parseDeleteMeetingArgs([])),
    (err) => err.exitCode === 2 && /usage: node delete-meeting\.mjs/.test(err.message)
  );
  assert.throws(
    () => validateDeleteMeetingArgs({ transcriptId: '   ', yes: false, dryRun: false }),
    (err) => err.exitCode === 2 && /usage: node delete-meeting\.mjs/.test(err.message)
  );
  assert.throws(
    () => validateDeleteMeetingArgs({ transcriptId: 'bad\nid', yes: false, dryRun: false }),
    (err) => err.exitCode === 2 && /invalid_transcript_id/.test(err.message)
  );
  assert.throws(
    () => validateDeleteMeetingArgs({ transcriptId: 'x'.repeat(513), yes: false, dryRun: false }),
    (err) => err.exitCode === 2 && /invalid_transcript_id/.test(err.message)
  );
  assert.throws(
    () => validateDeleteMeetingArgs(parseDeleteMeetingArgs(['abc123', '--yes', '--dry-run'])),
    (err) => err.exitCode === 2 && /conflicting_flags_yes_and_dry_run/.test(err.message)
  );
  assert.throws(
    () => parseDeleteMeetingArgs(['abc123', '--account', '--yes']),
    (err) => err.exitCode === 2 && /missing value for --account/.test(err.message)
  );
  assert.throws(
    () => parseDeleteMeetingArgs(['abc123', 'extra']),
    (err) => err.exitCode === 2 && /unexpected_positional_argument:extra/.test(err.message)
  );
  assert.throws(
    () => parseDeleteMeetingArgs(['abc123', '--bogus']),
    (err) => err.exitCode === 2 && /unknown_option:--bogus/.test(err.message)
  );
});

test('safety-first: without --yes, never calls graph or deleteFn and returns action_required', async () => {
  let graphCalls = 0;
  let deleteCalls = 0;

  const result = await runDeleteMeeting({
    argv: ['abc123'],
    graph: async () => {
      graphCalls += 1;
      return {};
    },
    deleteFn: async () => {
      deleteCalls += 1;
      return {};
    }
  });

  assert.equal(result.exitCode, 0);
  assert.equal(graphCalls, 0);
  assert.equal(deleteCalls, 0);
  assert.equal(result.envelope.ok, true);
  assert.equal(result.envelope.action, 'delete_transcript');
  assert.equal(result.envelope.status, 'action_required');
  assert.equal(result.envelope.dry_run, true);
  assert.equal(result.envelope.confirmation_required, true);
  assert.equal(result.envelope.deleted, false);
  assert.equal(result.envelope.preview_checked, false);
});

test('safety-first: explicit --dry-run never mutates and returns dry_run status', async () => {
  let deleteCalls = 0;

  const result = await runDeleteMeeting({
    argv: ['abc123', '--dry-run'],
    graph: async () => {
      throw new Error('should_not_query_without_check');
    },
    deleteFn: async () => {
      deleteCalls += 1;
      return {};
    }
  });

  assert.equal(result.exitCode, 0);
  assert.equal(deleteCalls, 0);
  assert.equal(result.envelope.status, 'dry_run');
  assert.equal(result.envelope.dry_run, true);
  assert.equal(result.envelope.confirmation_required, true);
  assert.equal(result.envelope.deleted, false);
});

test('dry-run --check: fetches read-only metadata without calling deleteFn', async () => {
  const queries = [];
  let deleteCalls = 0;

  const result = await runDeleteMeeting({
    argv: [SAMPLE_MEETING.id, '--dry-run', '--check', '--account', 'test@example.com'],
    graph: async ({ query, variables, account }) => {
      queries.push({ query, variables, account });
      return { transcript: SAMPLE_MEETING };
    },
    deleteFn: async () => {
      deleteCalls += 1;
      return {};
    }
  });

  assert.equal(result.exitCode, 0);
  assert.equal(deleteCalls, 0);
  assert.equal(queries.length, 1);
  assert.match(queries[0].query, /query TranscriptDeletePreview/);
  assert.doesNotMatch(queries[0].query, /deleteTranscript/);
  assert.equal(queries[0].account, 'test@example.com');
  assert.equal(result.envelope.status, 'dry_run');
  assert.equal(result.envelope.deleted, false);
  assert.equal(result.envelope.preview_checked, true);
  assert.equal(result.envelope.found, true);
  assert.equal(result.envelope.metadata.title, 'Test Meeting To Delete');
  assert.equal(result.envelope.metadata.dateString, '2026-09-29T14:30:00.000Z');
  assert.equal(result.envelope.metadata.duration, 25);
  assert.equal(result.envelope.metadata.channel, 'MM-Support');
});

test('dry-run --check: missing transcript reports found=false without erroring or mutating', async () => {
  let deleteCalls = 0;

  const result = await runDeleteMeeting({
    argv: ['missing-id', '--check'],
    graph: async () => ({ transcript: null }),
    deleteFn: async () => {
      deleteCalls += 1;
      return {};
    }
  });

  assert.equal(result.exitCode, 0);
  assert.equal(deleteCalls, 0);
  assert.equal(result.envelope.status, 'action_required');
  assert.equal(result.envelope.found, false);
  assert.equal(result.envelope.metadata, null);
  assert.equal(result.envelope.deleted, false);
});

test('--yes: executes deleteTranscript mutation and structures deleted metadata', async () => {
  const calls = [];

  const result = await runDeleteMeeting({
    argv: [SAMPLE_MEETING.id, '--yes', '--account', 'test@example.com'],
    deleteFn: async ({ transcriptId, account, query }) => {
      calls.push({ transcriptId, account, query });
      return SAMPLE_MEETING;
    }
  });

  assert.equal(result.exitCode, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].transcriptId, SAMPLE_MEETING.id);
  assert.equal(calls[0].account, 'test@example.com');
  assert.match(calls[0].query, /mutation DeleteTranscript/);
  assert.equal(result.envelope.ok, true);
  assert.equal(result.envelope.status, 'deleted');
  assert.equal(result.envelope.dry_run, false);
  assert.equal(result.envelope.confirmation_required, false);
  assert.equal(result.envelope.deleted, true);
  assert.equal(result.envelope.preview_checked, false);
  assert.equal(result.envelope.pre_delete_metadata, null);
  assert.equal(result.envelope.metadata.title, 'Test Meeting To Delete');
  assert.equal(result.envelope.metadata.channel, 'MM-Support');
  assert.match(result.envelope.note, /MEETING_DELETED/);
});

test('--yes --check: verifies preview exists first, then deletes; fails closed if missing', async () => {
  const order = [];
  const okResult = await runDeleteMeeting({
    argv: [SAMPLE_MEETING.id, '--yes', '--check'],
    graph: async () => {
      order.push('preview');
      return { transcript: SAMPLE_MEETING };
    },
    deleteFn: async () => {
      order.push('delete');
      return SAMPLE_MEETING;
    }
  });

  assert.equal(okResult.exitCode, 0);
  assert.deepEqual(order, ['preview', 'delete']);
  assert.equal(okResult.envelope.deleted, true);
  assert.equal(okResult.envelope.pre_delete_metadata.title, 'Test Meeting To Delete');

  let deletedWhenMissing = false;
  const missingResult = await runDeleteMeeting({
    argv: ['missing-id', '--yes', '--check'],
    graph: async () => ({ transcript: null }),
    deleteFn: async () => {
      deletedWhenMissing = true;
      return {};
    }
  });

  assert.equal(deletedWhenMissing, false);
  assert.equal(missingResult.exitCode, 1);
  assert.equal(missingResult.error.kind, 'object_not_found');
  assert.match(missingResult.error.message, /^transcript_not_found:missing-id$/);
});

test('--yes: empty deleteTranscript payload fails closed with exitCode 1', async () => {
  const result = await runDeleteMeeting({
    argv: ['abc123', '--yes'],
    deleteFn: async () => null
  });

  assert.equal(result.exitCode, 1);
  assert.equal(result.error.message, 'delete_transcript_empty_response');
});

test('client deleteTranscript + firefliesGraphQL: sends Bearer POST and extracts rate-limit/permission error kinds', async (t) => {
  const workspaceRoot = createWorkspaceWithSecret(t);
  const previousRoot = process.env.WORKSPACE_ROOT;
  process.env.WORKSPACE_ROOT = workspaceRoot;
  t.after(() => {
    if (previousRoot === undefined) {
      delete process.env.WORKSPACE_ROOT;
    } else {
      process.env.WORKSPACE_ROOT = previousRoot;
    }
  });

  const requests = [];
  const deleted = await deleteTranscript({
    transcriptId: SAMPLE_MEETING.id,
    account: 'test@example.com',
    query: buildDeleteTranscriptMutation(),
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ data: { deleteTranscript: SAMPLE_MEETING } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.fireflies.ai/graphql');
  assert.equal(requests[0].init.headers.Authorization, 'Bearer test-fireflies-api-key');
  assert.equal(JSON.parse(requests[0].init.body).variables.transcriptId, SAMPLE_MEETING.id);
  assert.equal(deleted.title, SAMPLE_MEETING.title);

  await assert.rejects(
    () => firefliesGraphQL({
      query: buildDeleteTranscriptMutation(),
      variables: { transcriptId: SAMPLE_MEETING.id },
      fetchImpl: async () => new Response(JSON.stringify({
        errors: [{
          message: 'Rate limit exceeded',
          extensions: { code: 'too_many_requests', retryAfter: '2026-12-09T11:00:00Z' }
        }]
      }), { status: 429 })
    }),
    (err) => err.status === 429 && err.kind === 'too_many_requests' && err.retryAfter === '2026-12-09T11:00:00Z'
  );

  await assert.rejects(
    () => firefliesGraphQL({
      query: buildDeleteTranscriptMutation(),
      variables: { transcriptId: SAMPLE_MEETING.id },
      fetchImpl: async () => new Response(JSON.stringify({
        errors: [{
          message: 'Requires elevated privilege',
          extensions: { code: 'require_elevated_privilege' }
        }]
      }), { status: 200 })
    }),
    (err) => err.message === 'graphql_error' && err.kind === 'require_elevated_privilege'
  );

  await assert.rejects(
    () => deleteTranscript({ transcriptId: '  ', fetchImpl: async () => { throw new Error('should_not_fetch'); } }),
    (err) => err.exitCode === 2 && err.message === 'transcript_id_required'
  );

  const extracted = extractFirefliesErrorDetails({
    status: 429,
    body: {
      errors: [{ message: 'Too many requests', extensions: { code: 'too_many_requests', retryAfter: 1700000000 } }]
    }
  });
  assert.deepEqual(extracted, {
    status: 429,
    codes: ['too_many_requests'],
    messages: ['Too many requests'],
    retryAfter: 1700000000
  });
});

test('cli subprocess: offline safety-first preview and usage errors work without secrets.json', (t) => {
  const emptyWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'fireflies-delete-cli-'));
  t.after(() => fs.rmSync(emptyWorkspace, { recursive: true, force: true }));

  const noArgs = spawnSync(process.execPath, [DELETE_SCRIPT], {
    cwd: emptyWorkspace,
    env: { ...process.env, WORKSPACE_ROOT: emptyWorkspace, PWD: emptyWorkspace },
    encoding: 'utf8',
    timeout: 15000
  });
  assert.equal(noArgs.status, 2);
  assert.equal(JSON.parse(noArgs.stderr).ok, false);

  const conflict = spawnSync(process.execPath, [DELETE_SCRIPT, 'abc123', '--yes', '--dry-run'], {
    cwd: emptyWorkspace,
    env: { ...process.env, WORKSPACE_ROOT: emptyWorkspace, PWD: emptyWorkspace },
    encoding: 'utf8',
    timeout: 15000
  });
  assert.equal(conflict.status, 2);
  assert.match(JSON.parse(conflict.stderr).error, /conflicting_flags_yes_and_dry_run/);

  const implicitSafe = spawnSync(process.execPath, [DELETE_SCRIPT, 'abc123'], {
    cwd: emptyWorkspace,
    env: { ...process.env, WORKSPACE_ROOT: emptyWorkspace, PWD: emptyWorkspace },
    encoding: 'utf8',
    timeout: 15000
  });
  assert.equal(implicitSafe.status, 0);
  const implicitJson = JSON.parse(implicitSafe.stdout);
  assert.equal(implicitJson.status, 'action_required');
  assert.equal(implicitJson.dry_run, true);
  assert.equal(implicitJson.deleted, false);

  const explicitDryRun = spawnSync(process.execPath, [DELETE_SCRIPT, 'abc123', '--dry-run'], {
    cwd: emptyWorkspace,
    env: { ...process.env, WORKSPACE_ROOT: emptyWorkspace, PWD: emptyWorkspace },
    encoding: 'utf8',
    timeout: 15000
  });
  assert.equal(explicitDryRun.status, 0);
  const dryRunJson = JSON.parse(explicitDryRun.stdout);
  assert.equal(dryRunJson.status, 'dry_run');
  assert.equal(dryRunJson.dry_run, true);
  assert.equal(dryRunJson.deleted, false);
});

test('direct-run guard: importing delete-meeting does not execute CLI', async () => {
  const mod = await import(pathToFileURL(DELETE_SCRIPT).href);
  assert.equal(typeof mod.runDeleteMeeting, 'function');
  assert.equal(isDirectRun(), false);
  assert.equal(isDirectRun(['node']), false);
  assert.equal(isDirectRun(['node', path.join(os.tmpdir(), 'missing-delete-entry.mjs')]), false);
});
