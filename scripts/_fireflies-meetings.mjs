import { yamlString, yamlDurationMinutes } from './_yaml-helpers.mjs';

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function slugify(value) {
  return normalizeText(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-') || 'ohne-channel';
}

export const LIST_MEETINGS_FIELDS = `
  id
  title
  date
  dateString
  duration
  transcript_url
  organizer_email
  host_email
  channels {
    id
    title
  }
`;

export const DELETE_TRANSCRIPT_FIELDS = LIST_MEETINGS_FIELDS;

export const MINIMAL_MEETING_FIELDS = `
  id
  title
  date
  dateString
  duration
  transcript_url
  meeting_link
  organizer_email
  host_email
  calendar_id
  cal_id
  calendar_type
  participants
  fireflies_users
  workspace_users
  speakers {
    id
    name
  }
  meeting_attendees {
    displayName
    email
    phoneNumber
    name
    location
  }
  meeting_attendance {
    name
    join_time
    leave_time
  }
  channels {
    id
    title
    is_private
  }
  user {
    user_id
    email
    name
    is_admin
    integrations
  }
  meeting_info {
    fred_joined
    silent_meeting
    summary_status
  }
  summary {
    keywords
    action_items
    outline
    shorthand_bullet
    overview
    notes
    bullet_gist
    gist
    short_summary
    short_overview
    meeting_type
    topics_discussed
    transcript_chapters
    extended_sections {
      title
      content
    }
  }
  shared_with {
    email
    name
    expires_at
  }
  apps_preview {
    outputs {
      transcript_id
      user_id
      app_id
      created_at
      title
      prompt
      response
    }
  }
  is_live
`;

const SENTENCE_FIELDS = `  sentences {
    index
    speaker_name
    speaker_id
    text
    raw_text
    start_time
    end_time
    ai_filters {
      task
      pricing
      metric
      question
      date_and_time
      text_cleanup
      sentiment
    }
  }
`;

export const FULL_ONLY_MEETING_FIELDS = `
${SENTENCE_FIELDS}`;

export const SENTENCES_ONLY_MEETING_FIELDS = `
  id
${SENTENCE_FIELDS}`;

export const GET_MEETING_FORMATS = ['json', 'markdown'];
export const GET_MEETING_MODES = ['minimal', 'full', 'sentences-only'];

export function buildGetMeetingQuery(mode = 'minimal') {
  const fields = mode === 'sentences-only'
    ? SENTENCES_ONLY_MEETING_FIELDS
    : `${MINIMAL_MEETING_FIELDS}
    ${mode === 'full' ? FULL_ONLY_MEETING_FIELDS : ''}`;

  return `query Transcript($transcriptId: String!) {
  transcript(id: $transcriptId) {
    ${fields}
  }
}`;
}

export function buildProbeQuery(includePaid = false, includeSummary = false) {
  const lines = [
    'query ProbeMeeting($transcriptId: String!) {',
    '  transcript(id: $transcriptId) {',
    '    id',
    '    title',
    '    transcript_url',
    '    meeting_link',
    '    organizer_email',
    '    participants',
    '    speakers { id name }',
    '    meeting_attendees { displayName email phoneNumber name location }',
    '    meeting_attendance { name join_time leave_time }',
    '    channels { id title is_private }',
    '    user { user_id email name is_admin integrations }',
    '    meeting_info { fred_joined silent_meeting summary_status }',
    '    shared_with { email name expires_at }',
    '    apps_preview { outputs { transcript_id user_id app_id created_at title prompt response } }',
    '    is_live'
  ];

  if (includePaid) {
    lines.push('    audio_url', '    video_url', '    analytics { __typename }');
  }

  if (includeSummary) {
    lines.push(
      '    summary {',
      '      keywords',
      '      action_items',
      '      outline',
      '      shorthand_bullet',
      '      overview',
      '      bullet_gist',
      '      gist',
      '      short_summary',
      '      short_overview',
      '      meeting_type',
      '      topics_discussed',
      '    }'
    );
  }

  lines.push('  }', '}');
  return lines.join('\n');
}

export function buildProbeCapabilities(meeting, options = {}) {
  const paidRequested = options.paidRequested === true;
  const summaryRequested = options.summaryRequested === true;

  return {
    transcript_url: Boolean(meeting?.transcript_url),
    meeting_link: Boolean(meeting?.meeting_link),
    organizer_email: Boolean(meeting?.organizer_email),
    participants_count: Array.isArray(meeting?.participants) ? meeting.participants.length : null,
    speakers_count: Array.isArray(meeting?.speakers) ? meeting.speakers.length : null,
    meeting_attendees_count: Array.isArray(meeting?.meeting_attendees) ? meeting.meeting_attendees.length : null,
    meeting_attendance_count: Array.isArray(meeting?.meeting_attendance) ? meeting.meeting_attendance.length : null,
    channels_count: Array.isArray(meeting?.channels) ? meeting.channels.length : null,
    user_present: Boolean(meeting?.user),
    meeting_info_present: Boolean(meeting?.meeting_info),
    shared_with_count: Array.isArray(meeting?.shared_with) ? meeting.shared_with.length : null,
    apps_preview_count: Array.isArray(meeting?.apps_preview?.outputs) ? meeting.apps_preview.outputs.length : null,
    is_live: Boolean(meeting?.is_live),
    audio_url_present: paidRequested ? Boolean(meeting?.audio_url) : null,
    video_url_present: paidRequested ? Boolean(meeting?.video_url) : null,
    analytics_present: paidRequested ? Boolean(meeting?.analytics) : null,
    summary_present: summaryRequested ? Boolean(meeting?.summary) : null
  };
}

export function secondsToClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = String(Math.floor(total / 60)).padStart(2, '0');
  const secs = String(total % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export function buildCliFrontmatter(meeting) {
  const participants = Array.isArray(meeting?.participants)
    ? meeting.participants.filter((participant) => typeof participant === 'string')
    : [];
  const participantLines = participants.length
    ? ['participants:', ...participants.map((participant) => `  - ${yamlString(participant)}`)]
    : ['participants: []'];
  const date = meeting?.dateString ?? meeting?.date ?? null;

  return [
    '---',
    `id: ${yamlString(meeting?.id ?? null)}`,
    `title: ${yamlString(meeting?.title ?? null)}`,
    `date: ${yamlString(date)}`,
    `duration_minutes: ${yamlDurationMinutes(meeting?.duration)}`,
    ...participantLines,
    `source: ${yamlString('fireflies.ai')}`,
    `type: ${yamlString('meeting-transcript')}`,
    '---'
  ].join('\n');
}

function resolveSpeakerLabel(sentence, speakerMap) {
  const fallback = sentence.speaker_name ?? 'Unknown Speaker';
  if (!speakerMap) return fallback;
  const id = sentence.speaker_id === null || sentence.speaker_id === undefined
    ? null
    : String(sentence.speaker_id);
  if (id !== null && speakerMap.byId.has(id)) return speakerMap.byId.get(id);
  const name = sentence.speaker_name === null || sentence.speaker_name === undefined
    ? null
    : sentence.speaker_name;
  if (name !== null && speakerMap.byName.has(name)) return speakerMap.byName.get(name);
  return fallback;
}

export function renderTranscriptMarkdown(meeting, options = {}) {
  const sentences = Array.isArray(meeting?.sentences) ? meeting.sentences : [];
  const bracketed = options.bracketed !== false;
  const body = sentences.length
    ? sentences
      .map((sentence) => {
        const clock = secondsToClock(sentence.start_time);
        const prefix = bracketed ? `[${clock}]` : clock;
        const speaker = resolveSpeakerLabel(sentence, options.speakerMap);
        const text = sentence.text ?? sentence.raw_text ?? '';
        return `#### ${prefix} ${speaker}\n${text}`;
      })
      .join('\n\n')
    : '_Keine Satzdaten verfügbar._';

  return options.withFrontmatter ? `${buildCliFrontmatter(meeting)}\n\n${body}` : body;
}

function rejectFlagValue(flag, value) {
  if (value === undefined || value === '' || value.startsWith('--')) {
    throw new Error(`missing value for ${flag}`);
  }
}

export function parseSpeakerMap(raw) {
  const text = String(raw ?? '').trim();
  const entries = [];

  if (text.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('invalid_speaker_map_json');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('invalid_speaker_map_json');
    }
    for (const [key, value] of Object.entries(parsed)) {
      entries.push([key, value]);
    }
  } else {
    for (const pair of text.split(',')) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const separator = trimmed.indexOf('=');
      if (separator === -1) {
        throw new Error('invalid_speaker_map_entry');
      }
      entries.push([trimmed.slice(0, separator), trimmed.slice(separator + 1)]);
    }
  }

  const byId = new Map();
  const byName = new Map();
  const resolved = [];

  for (const [rawKey, rawValue] of entries) {
    const key = String(rawKey).trim();
    const value = rawValue === null || rawValue === undefined || typeof rawValue === 'object'
      ? ''
      : String(rawValue).trim();
    if (!key) continue;
    if (!value) {
      throw new Error('speaker_map_empty_value');
    }
    byName.set(key, value);
    resolved.push([key, value]);
  }

  for (const [key, value] of resolved) {
    const numeric = key.match(/^\d+$/);
    if (numeric) {
      byId.set(numeric[0], value);
    }
  }

  for (const [key, value] of resolved) {
    const speaker = key.match(/^speaker\s+(\d+)$/i);
    if (speaker && !byId.has(speaker[1])) {
      byId.set(speaker[1], value);
    }
  }

  return { byId, byName };
}

export function parseGetMeetingArgs(argv) {
  const args = {
    mode: 'minimal',
    modeExplicit: false,
    format: 'json',
    sentencesOnly: false,
    withFrontmatter: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];

    if (!arg.startsWith('--')) {
      if (args.transcriptId !== undefined) {
        throw new Error(`unexpected_positional_argument:${arg}`);
      }
      args.transcriptId = arg;
    } else if (arg === '--mode'
      || arg === '--format'
      || arg === '--output'
      || arg === '--speaker-map'
      || arg === '--lease-id'
      || arg === '--workspace-lock-root'
      || arg === '--workspace'
      || arg === '--python') {
      rejectFlagValue(arg, next);
      if (arg === '--mode') {
        args.mode = next;
        args.modeExplicit = true;
      } else if (arg === '--format') {
        args.format = next;
      } else if (arg === '--output') {
        args.output = next;
      } else if (arg === '--speaker-map') {
        args.speakerMap = next;
      } else if (arg === '--lease-id') {
        args.leaseId = next;
      } else if (arg === '--workspace-lock-root') {
        args.workspaceLockRoot = next;
      } else if (arg === '--workspace') {
        args.workspace = next;
      } else {
        args.python = next;
      }
      i += 1;
    } else if (arg === '--sentences-only') {
      args.sentencesOnly = true;
    } else if (arg === '--with-frontmatter') {
      args.withFrontmatter = true;
    }
  }

  if (args.format === 'markdown' && args.mode === 'minimal' && !args.modeExplicit && !args.sentencesOnly) {
    args.mode = 'sentences-only';
  }

  return args;
}

export function resolveGetMeetingMode(args) {
  const effective = args.sentencesOnly ? 'sentences-only' : args.mode;
  if (args.withFrontmatter && !args.modeExplicit && effective === 'sentences-only') {
    return 'full';
  }
  return effective;
}

export function validateGetMeetingArgs(args) {
  if (!args.transcriptId) {
    throw new Error('usage: node get-meeting.mjs <transcriptId> [--mode minimal|full|sentences-only] [--format json|markdown] [--output <file>] [--sentences-only]');
  }

  if (!GET_MEETING_MODES.includes(args.mode)) {
    throw new Error('mode_must_be_minimal_full_or_sentences_only');
  }

  if (!GET_MEETING_FORMATS.includes(args.format)) {
    throw new Error('format_must_be_json_or_markdown');
  }

  if (args.withFrontmatter && args.format !== 'markdown') {
    throw new Error('frontmatter_requires_markdown_format');
  }

  if (args.output) {
    if (!String(args.output).endsWith('.meeting-export.json')) {
      throw new Error('output_must_end_with_meeting_export_json: use data/<name>.meeting-export.json');
    }
    if (args.format !== 'json') {
      throw new Error('output_requires_json_record_export: use --format json for a record export');
    }
    if (!args.leaseId) {
      throw new Error('output_requires_lease_id: pass the active workspace lease id');
    }
    if (!args.workspaceLockRoot) {
      throw new Error('output_requires_workspace_lock_root: pass the trusted workspace-lock skill root');
    }
  }

  return args;
}

export function buildListMeetingsRequest(options = {}, fields = LIST_MEETINGS_FIELDS) {
  const allowedScopes = new Set(['title', 'sentences', 'all']);

  if (options.scope && !allowedScopes.has(options.scope)) {
    throw new Error('scope_must_be_title_sentences_or_all');
  }

  if (options.scope && !options.keyword) {
    throw new Error('scope_requires_keyword');
  }

  const variableDefs = [];
  const queryArgs = [];
  const variables = {};

  if (options.keyword) {
    variableDefs.push('$keyword: String');
    queryArgs.push('keyword: $keyword');
    variables.keyword = options.keyword;
  }

  if (options.fromDate) {
    variableDefs.push('$fromDate: DateTime');
    queryArgs.push('fromDate: $fromDate');
    variables.fromDate = options.fromDate;
  }

  if (options.toDate) {
    variableDefs.push('$toDate: DateTime');
    queryArgs.push('toDate: $toDate');
    variables.toDate = options.toDate;
  }

  if (typeof options.limit !== 'undefined') {
    variableDefs.push('$limit: Int');
    queryArgs.push('limit: $limit');
    variables.limit = options.limit;
  }

  if (typeof options.skip !== 'undefined') {
    variableDefs.push('$skip: Int');
    queryArgs.push('skip: $skip');
    variables.skip = options.skip;
  }

  if (options.host_email) {
    variableDefs.push('$host_email: String');
    queryArgs.push('host_email: $host_email');
    variables.host_email = options.host_email;
  }

  if (options.user_id) {
    variableDefs.push('$user_id: String');
    queryArgs.push('user_id: $user_id');
    variables.user_id = options.user_id;
  }

  if (options.channel_id) {
    variableDefs.push('$channel_id: String');
    queryArgs.push('channel_id: $channel_id');
    variables.channel_id = options.channel_id;
  }

  if (options.scope) {
    queryArgs.push(`scope: ${options.scope}`);
  }

  const query = `query Transcripts(${variableDefs.join(', ')}) {
  transcripts(${queryArgs.join(', ')}) {
    ${fields}
  }
}`;

  return { query, variables };
}

const DELETE_MAX_ID_LENGTH = 512;
const DELETE_CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F]/;

function deleteUsageError(message) {
  const error = new Error(message);
  error.exitCode = 2;
  return error;
}

function hasUnpairedSurrogate(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * Build the read-only GraphQL query used to inspect transcript metadata before deletion.
 */
export function buildDeleteTranscriptPreviewQuery(fields = DELETE_TRANSCRIPT_FIELDS) {
  return `query TranscriptDeletePreview($transcriptId: String!) {
  transcript(id: $transcriptId) {
    ${fields}
  }
}`;
}

/**
 * Build the Fireflies deleteTranscript GraphQL mutation.
 */
export function buildDeleteTranscriptMutation(fields = DELETE_TRANSCRIPT_FIELDS) {
  return `mutation DeleteTranscript($transcriptId: String!) {
  deleteTranscript(id: $transcriptId) {
    ${fields}
  }
}`;
}

/**
 * Normalize transcript metadata fields returned before or after deletion.
 */
export function extractDeleteMeetingMetadata(meeting) {
  if (!meeting || typeof meeting !== 'object' || Array.isArray(meeting)) {
    return null;
  }

  const channels = Array.isArray(meeting.channels)
    ? meeting.channels
        .filter((channel) => channel && typeof channel === 'object')
        .map((channel) => ({
          id: channel.id ?? null,
          title: channel.title ?? null
        }))
    : [];
  const primaryChannel = channels[0] ?? null;

  return {
    id: meeting.id ?? null,
    title: meeting.title ?? null,
    date: meeting.date ?? null,
    dateString: meeting.dateString ?? null,
    duration: meeting.duration ?? null,
    organizer_email: meeting.organizer_email ?? null,
    host_email: meeting.host_email ?? null,
    transcript_url: meeting.transcript_url ?? null,
    channel: primaryChannel ? (primaryChannel.title ?? primaryChannel.id ?? null) : null,
    channels
  };
}

/**
 * Parse CLI arguments for delete-meeting.mjs.
 */
export function parseDeleteMeetingArgs(argv) {
  const args = {
    transcriptId: undefined,
    yes: false,
    dryRun: false,
    check: false,
    account: undefined
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];

    if (!arg.startsWith('--')) {
      if (args.transcriptId !== undefined) {
        throw deleteUsageError(`unexpected_positional_argument:${arg}`);
      }
      args.transcriptId = arg;
    } else if (arg === '--account') {
      try {
        rejectFlagValue(arg, next);
      } catch (error) {
        error.exitCode = 2;
        throw error;
      }
      args.account = next;
      i += 1;
    } else if (arg === '--yes') {
      args.yes = true;
    } else if (arg === '--dry-run') {
      args.dryRun = true;
    } else if (arg === '--check') {
      args.check = true;
    } else {
      throw deleteUsageError(`unknown_option:${arg}`);
    }
  }

  return args;
}

/**
 * Validate parsed arguments for delete-meeting.mjs before any secrets or API call.
 */
export function validateDeleteMeetingArgs(args) {
  if (!args || typeof args.transcriptId !== 'string' || args.transcriptId.trim() === '') {
    throw deleteUsageError(
      'usage: node delete-meeting.mjs <transcriptId> [--dry-run] [--yes] [--check] [--account <email>]'
    );
  }

  if (args.transcriptId.length > DELETE_MAX_ID_LENGTH
    || DELETE_CONTROL_CHAR_PATTERN.test(args.transcriptId)
    || hasUnpairedSurrogate(args.transcriptId)) {
    throw deleteUsageError('invalid_transcript_id');
  }

  if (args.yes && args.dryRun) {
    throw deleteUsageError('conflicting_flags_yes_and_dry_run: pass either --dry-run or --yes, never both');
  }

  return args;
}
