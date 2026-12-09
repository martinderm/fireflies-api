import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  deleteTranscript,
  firefliesGraphQL,
  printError,
  printJson
} from './_fireflies-client.mjs';
import {
  buildDeleteTranscriptMutation,
  buildDeleteTranscriptPreviewQuery,
  extractDeleteMeetingMetadata,
  parseDeleteMeetingArgs,
  validateDeleteMeetingArgs
} from './_fireflies-meetings.mjs';

async function fetchDeletePreview({ transcriptId, account, graph, fetchImpl }) {
  const data = await graph({
    query: buildDeleteTranscriptPreviewQuery(),
    variables: { transcriptId },
    account,
    fetchImpl
  });
  const meeting = data?.transcript ?? null;
  return {
    found: meeting !== null,
    metadata: extractDeleteMeetingMetadata(meeting)
  };
}

/**
 * Execute the safe Fireflies transcript deletion workflow without directly touching local files.
 */
export async function runDeleteMeeting({
  argv = process.argv.slice(2),
  graph = firefliesGraphQL,
  deleteFn = deleteTranscript,
  fetchImpl = fetch
} = {}) {
  try {
    const args = validateDeleteMeetingArgs(parseDeleteMeetingArgs(argv));
    const confirmed = args.yes === true && args.dryRun !== true;

    if (!confirmed) {
      let found = null;
      let metadata = null;
      if (args.check) {
        const preview = await fetchDeletePreview({
          transcriptId: args.transcriptId,
          account: args.account,
          graph,
          fetchImpl
        });
        found = preview.found;
        metadata = preview.metadata;
      }

      const envelope = {
        ok: true,
        action: 'delete_transcript',
        status: args.dryRun ? 'dry_run' : 'action_required',
        dry_run: true,
        confirmation_required: true,
        deleted: false,
        transcript_id: args.transcriptId,
        account: args.account ?? null,
        preview_checked: args.check,
        found,
        metadata,
        message: args.dryRun
          ? 'Dry-run: no Fireflies mutation sent. Pass --yes to permanently delete this transcript.'
          : 'Action required: no Fireflies mutation sent without --yes. Pass --yes to delete or --dry-run / --check to preview.'
      };

      return { exitCode: 0, envelope };
    }

    let preDeleteMetadata = null;
    if (args.check) {
      const preview = await fetchDeletePreview({
        transcriptId: args.transcriptId,
        account: args.account,
        graph,
        fetchImpl
      });
      if (!preview.found) {
        const error = new Error(`transcript_not_found:${args.transcriptId}`);
        error.kind = 'object_not_found';
        error.exitCode = 1;
        throw error;
      }
      preDeleteMetadata = preview.metadata;
    }

    const deletedRaw = await deleteFn({
      transcriptId: args.transcriptId,
      account: args.account,
      query: buildDeleteTranscriptMutation(),
      fetchImpl,
      graphql: graph
    });

    if (!deletedRaw || typeof deletedRaw !== 'object' || Array.isArray(deletedRaw)) {
      const error = new Error('delete_transcript_empty_response');
      error.exitCode = 1;
      throw error;
    }

    const deletedMetadata = extractDeleteMeetingMetadata(deletedRaw);
    const envelope = {
      ok: true,
      action: 'delete_transcript',
      status: 'deleted',
      dry_run: false,
      confirmation_required: false,
      deleted: true,
      transcript_id: deletedMetadata?.id ?? args.transcriptId,
      account: args.account ?? null,
      preview_checked: args.check,
      metadata: deletedMetadata,
      pre_delete_metadata: args.check ? preDeleteMetadata : null,
      note: 'Fireflies returns the same Transcript shape whether deleted globally or removed from a co-owner account (see MEETING_DELETED audit event delete_mode).'
    };

    return { exitCode: 0, envelope };
  } catch (error) {
    return {
      exitCode: Number.isInteger(error?.exitCode) ? error.exitCode : 1,
      error
    };
  }
}

async function runDeleteMeetingCli() {
  const result = await runDeleteMeeting();
  if (result.envelope) {
    printJson(result.envelope);
  } else {
    printError(result.error);
  }
  process.exitCode = result.exitCode;
}

function safeRealPath(candidate) {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return null;
  }
}

/**
 * Determine whether this module was invoked directly as the CLI entrypoint (including via junction/symlink).
 */
export function isDirectRun(argv = process.argv, moduleUrl = import.meta.url) {
  const entry = argv?.[1];
  if (typeof entry !== 'string' || entry === '') return false;
  const entryRealPath = safeRealPath(path.resolve(entry));
  if (!entryRealPath) return false;
  const moduleRealPath = safeRealPath(fileURLToPath(moduleUrl));
  return moduleRealPath !== null && entryRealPath === moduleRealPath;
}

if (isDirectRun()) {
  runDeleteMeetingCli();
}
