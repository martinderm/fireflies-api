# Fireflies Mutation: Delete Transcript

Stand: 2026-12-09

## Zweck

Die GraphQL-Mutation `deleteTranscript` löscht ein einzelnes Transkript bzw. Meeting anhand seiner eindeutigen ID in Fireflies.ai.

## Endpoint und Auth

- Endpoint: `https://api.fireflies.ai/graphql`
- Auth: `Authorization: Bearer <api_key>`

## Signatur und Rückgabe

- Mutation: `deleteTranscript(id: $transcriptId)` mit `id: String!` (erforderlich)
- Rückgabetyp: `Transcript` (Felder des gelöschten Transkripts)

Minimales Beispiel (offizielle Doku):

```graphql
mutation DeleteTranscript($transcriptId: String!) {
  deleteTranscript(id: $transcriptId) {
    id
    title
    date
    duration
    organizer_email
  }
}
```

## Berechtigungen und Co-Owned Meetings

- Eigene Meetings dürfen reguläre Nutzer löschen.
- Meetings anderer Team-Mitglieder erfordern Team-Admin-Rechte (`require_elevated_privilege` bei fehlenden Rechten).
- Bei Meetings mit mehreren Eigentümern (`multi-owner` / geteilte Meetings) entscheidet Fireflies serverseitig:
  - **Globale Löschung für alle**: wenn der Aufrufer Host/Organizer, Team-Admin im Namen des Hosts oder der letzte verbleibende Eigentümer ist (bei Co-Owned Meetings zusätzlich Team-Delete-Recht erforderlich, sofern kein Eigentümer/letzter Eigentümer).
  - **Nur aus eigenem Konto entfernt**: für alle anderen Co-Owner bleibt das Transkript bei den übrigen Eigentümern erhalten.
- Die GraphQL-Antwort liefert in beiden Fällen dasselbe `Transcript`-Objekt und unterscheidet nicht zwischen `deleted` und `removed`. Das Audit-Event `MEETING_DELETED` protokolliert den Modus im Feld `delete_mode` (`deleted` oder `removed`).

## Rate Limit und typische Fehlercodes

- **Rate Limit:** strikt **10 Requests pro Minute** über alle User-Tiers. Bei Überschreitung liefert Fireflies `too_many_requests` (HTTP 429 bzw. GraphQL-Error-Code) inklusive `retryAfter`-Zeitstempel.
- **`require_elevated_privilege`:** fehlende Eigentümer-/Admin-/Team-Delete-Berechtigung.
- **`object_not_found` / `invalid_arguments`:** Transkript existiert nicht, kein Zugriff oder ungültige/fehlende `id`.
- **Plan-Hinweis:** Das CLI-Skript `scripts/delete-meeting.mjs` fragt bewusst nur planunabhängige Standardfelder ab (`id`, `title`, `date`, `dateString`, `duration`, `organizer_email`, `host_email`, `transcript_url`, `channels { id title }`) und lässt `audio_url` weg, damit Free-Plan-Accounts keinen `paid_required`-Fehler erhalten.

## Lokaler Safety-First-Vertrag (`scripts/delete-meeting.mjs`)

- **Standardmäßig keine Mutation:** Ohne `--yes` wird **niemals** `deleteTranscript` gesendet (`status: "action_required"` bzw. bei `--dry-run` `status: "dry_run"`, jeweils `dry_run: true`, `deleted: false`).
- **`--dry-run` und `--yes` sind gegenseitig exklusiv:** Gleichzeitige Übergabe bricht vor jedem API-Call mit Exit 2 (`conflicting_flags_yes_and_dry_run`) ab.
- **Optionaler Metadaten-Check (`--check`):**
  - Mit `--check` (ohne `--yes` oder mit `--dry-run --check`): führt nur die read-only-Query `TranscriptDeletePreview` aus und gibt `title`, `dateString`, `duration` und `channel` zurück.
  - Mit `--yes --check`: prüft zuerst read-only per `TranscriptDeletePreview`; fehlt das Transkript (`transcript: null`), bricht das Skript fail-closed (`transcript_not_found`, Exit 1) **vor** der Mutation ab.
- **Keine lokalen Dateimutationen:** `delete-meeting.mjs` löscht nur das Remote-Transkript in Fireflies; lokale Dateien unter `memory/evidence/meetings/` und `meetings.json` bleiben unberührt.

```bash
# Sichere Offline-Vorschau (keine Mutation, keine Secrets nötig)
node scripts/delete-meeting.mjs <transcriptId> --dry-run

# Read-only Metadaten-Check vor Löschung
node scripts/delete-meeting.mjs <transcriptId> --dry-run --check

# Explizit bestätigte Löschung mit Vorab-Check
node scripts/delete-meeting.mjs <transcriptId> --yes --check
```

## Quellen

- Delete Transcript:
  - URL: https://docs.fireflies.ai/graphql-api/mutation/delete-transcript.md
  - Gelesen: 2026-12-09
- Error Codes:
  - URL: https://docs.fireflies.ai/miscellaneous/error-codes.md
  - Gelesen: 2026-12-09
- Audit Events (`MEETING_DELETED`):
  - URL: https://docs.fireflies.ai/graphql-api/query/audit-events.md
  - Gelesen: 2026-12-09
