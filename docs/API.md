# API guide for Person B

Exact types: [`shared/types.ts`](../shared/types.ts). Example replies: [`docs/samples/`](samples/).
Import the types with `import type { TeamSync } from '../../shared/types'`.

## Start in 2 minutes

```bash
npm install
npm run dev        # http://localhost:3000
```

- Your Vite app on `http://localhost:5173` is already allowed. For another address (a phone on Wi-Fi,
  for example), add it to `ALLOWED_ORIGINS` in `.env`, separated by commas.
- Easier: use a Vite proxy, then no origin setting is needed: `server: { proxy: { '/api': 'http://localhost:3000' } }`
- `/dev` on the server is a plain test page that uses every action. Look at it if something is unclear.
- When you run `npm run build` in `/client`, the server serves `client/dist` by itself.

## Tokens

1. `POST /api/rooms` (no body) returns one token each for intake, coordinator and every team. They are shown only once.
2. Send `Authorization: Bearer <token>` on every other call.
3. In links, put the token after `#`, for example `/team#<token>`. It then never reaches server logs.
4. The first report with the **intake** token returns a `residentToken`. That is the family's private status link.

Rooms are deleted after 48 hours.

## Screens and calls

| Screen | Token | Reads | Sends |
|---|---|---|---|
| Ask for help | intake | `GET /api/sync` | `POST /api/reports` |
| Family status | resident | `GET /api/sync` | `POST /api/reports` |
| Coordinator | coordinator | `GET /api/sync`, `GET /api/reports/:id/audio` | review, retry-ai, access-points, assignments, cases, warnings, reports, reset |
| Team | team | `GET /api/sync` | `PATCH /api/assignments/:id`, `POST /api/acks`, `POST /api/reports` |

## Polling

Call `GET /api/sync` every second. Send the last `ETag` back in `If-None-Match`. You get `304` with no body when
nothing changed, so keep what is on screen.

```ts
let etag = '';
async function poll(token: string) {
  const res = await fetch('/api/sync', {
    headers: { Authorization: `Bearer ${token}`, 'If-None-Match': etag },
  });
  if (res.status === 200) {
    etag = res.headers.get('ETag') ?? '';
    render(await res.json());
  }
}
```

Always show `notice` from sync.

## Send a report

```json
{
  "eventId": "2f1c0c9e-6f6e-4a53-9c4b-0c6f9d2f7a11",
  "text": "Ab terrace par hain, paani badh raha hai.",
  "observedAt": "2026-12-31T10:00:00.000Z",
  "clientSentAt": "2026-12-31T10:00:05.000Z"
}
```

- `eventId`: make one with `crypto.randomUUID()` when the person presses send. **Use the same one for every retry.**
  A new report returns 201. A retry returns 200 with the same `reportId` and `caseId`.
- An intake retry returns a new `residentToken`. Older ones also keep working.
- `observedAt`: when the person **saw** it. If they describe what is happening now, use the time they pressed send.
  If it is a forward or they do not know, leave it out. Do not fill it with the current time.
- Form values `label`, `need`, `complex`, `accessPointId`, `place` are optional. The coordinator sees them in `report.form`.
- Team only: `assignmentId` when the message is about that household. Leave it out for an entrance report.
- Coordinator only: `caseId` when a phone call is about an existing family.

**Voice:** send `FormData` with the same fields plus a file field `audio`. WAV (PCM) only, up to 25 seconds and 2 MB.
Mono 16 kHz 16-bit is best. Do not set `Content-Type` yourself.

**Play audio:** an `<audio>` tag cannot send the token. Fetch it with the header, then use `URL.createObjectURL(await res.blob())`.

`crypto.randomUUID()` and the microphone need HTTPS or `localhost`.

## Review a report (coordinator)

`POST /api/reports/:id/review`. Fill the form from `report.proposal` (AI) and `report.form` (sender), let the person
edit, then send **the final values on screen**. The server never applies the AI suggestion by itself.

```json
{ "decision": "confirm", "kind": "household_update", "baseVersion": 1, "place": "Terrace", "condition": "Water rising" }
```
```json
{ "decision": "confirm", "kind": "access_report", "accessPointId": "ap_1", "transportMode": "van",
  "accessStatus": "blocked", "description": "Tree fallen across the gate" }
```
```json
{ "decision": "reject" }
```

- `baseVersion` is the case's `currentVersion` on screen (0 for a new family). If someone changed the case meanwhile
  you get **409 `version_conflict`** and nothing changes. Sync again and show the new details.
- A missing or `null` field means "not mentioned" and keeps the current value.
- `complex`: use a name from `accessPoints` when you can. Another known building removes the old entrance. A name we do
  not know never removes a confirmed entrance.
- If `report.caseId` is `null`: send `caseId` to link a family by hand, or use `kind: "new_request"` to create one.
- `description` of an entrance warning goes to every team there. Keep family details out of it.
- `accessStatus: "clear"` only records the report. To clear the warning, a coordinator uses `PATCH /api/warnings/:id`.
  `report.relatedWarningId` tells you which one.
- One review makes one decision. If a family's message also says a gate is blocked, confirm the family details and add
  the warning with `POST /api/warnings`.
- A family that was closed needs `"reopen": true`.

**Show the flags** next to the suggestion:

| Flag | Meaning |
|---|---|
| `older_than_current` | Seen before the details we already have |
| `matches_earlier_place` | The family already moved away from this place |
| `time_unknown` | We do not know when this was seen |

**AI status:** `pending` and `processing` mean "AI is reading". For `failed` and `skipped`, show `aiMessage` and let the
person fill the form. `POST /api/reports/:id/retry-ai` tries again.

## Other coordinator actions

| Call | Body |
|---|---|
| `POST /api/access-points` | `{ "complex": "Shanti Residency", "name": "North gate", "aliases": [] }` |
| `POST /api/assignments` | `{ "caseId": "...", "teamId": "..." }`. The case must be reviewed first |
| `PATCH /api/cases/:id` | any of `need`, `complex`, `accessPointId`, `unreachable`, `needsMoreHelp`, `status: "closed"` |
| | To change to a building that is not in the list, also send `accessPointId` (`null` for no entrance), or you get 400 `entrance_mismatch` |
| `POST /api/warnings` | `{ "accessPointId": "...", "transportMode": "van", "description": "..." }` |
| `PATCH /api/warnings/:id` | `{ "status": "needs_recheck" or "cleared", "baseVersion": 1 }` |
| `POST /api/rooms/reset` | none. Resident tokens stop working, the others keep working |

`warnings[].recipients` shows which teams have seen each warning. `assignments[].caseAckPending` does the same for
household updates.

## Team actions

- `PATCH /api/assignments/:id` with `{ "status": "accepted", "caseVersion": 2 }`, then `on_site`, then
  `{ "status": "done", "outcome": "Family moved to the shelter" }`. `declined` is possible until the team is on site.
- `caseVersion` is optional. Send the version on screen, so a team never accepts details it has not seen.
- `case.needsAck` is true when the family's details changed. Show `case.changes`: it is the **combined** change since
  this team last acknowledged. It can be empty if the details changed and changed back.
- Every item in `warnings` with `needsAck` needs its own acknowledgement.
- `POST /api/acks` with `{ "assignmentId", "itemType": "case" or "warning", "itemId", "version" }`. Send the version **on
  screen**. If a newer one exists, the alert correctly stays.
- `entranceCheck: "entrance_unknown_check_manually"` means: a warning may affect this family, but its entrance is unknown.

## Errors

Always `{ "error": { "code": "...", "message": "..." } }`. The message is simple English and safe to show.

| Status | Meaning | What to do |
|---|---|---|
| 400 | Invalid input | Show the message |
| 401 | Bad token, or the room was deleted | Go to the start page |
| 403 | Wrong role | Check which token you use |
| 404 | Not found in this room | Sync again |
| 409 | Something changed, or the step is not possible now | Sync again and show the message |
| 413 | File too large or too long | Ask for a shorter recording |
| 429 | Too many requests, or this demo room is full | Wait. Keep the same `eventId` and retry. If it is full, show the message |
| 503 | `server_full`: no space for recordings or new rooms | Ask the person to type instead |

A retry also returns a new `residentToken`. Use the newest one: only the last 5 links of a family keep working.

If the network fails, keep the report on the phone and retry with the same `eventId`. Say "sent" only after a 200 or 201.
