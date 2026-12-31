# LAST CALL: Final Build Plan

Hack-Mas · 24-hour build · Based on LAST_CALL_RESEARCH.md

> For backend details (database, API, rules), `LAST_CALL_MASTER_PROMPT.md` is newer and wins.

## 1. What we are building

A mobile web app for flood relief. Residents ask for help, a coordinator reviews and assigns, and teams respond.

**The pitch:** when something changes, the right people know.

1. **Household update:** one family moves, and only that family's team is alerted.
2. **Shared obstacle:** one entrance is blocked, and every team with an open case there is warned. Family details are never shared.

**Main rule:** AI suggests, a person confirms, and code decides who is notified.

**Not static:** the walkthrough and the judges' own testing use the same API, database and AI. No result is scripted.

## 2. Scope

| Must work | Only if time is left | Not building |
|---|---|---|
| Text and voice reports | Offline queue for text reports | Route advice |
| Coordinator review and assignment | Map display | Automatic dispatch |
| Household updates with versions | Fuzzy place search | Multi-agent AI or vector database |
| Shared entrance warnings | | Real 112 integration |
| Judge rooms, reset, walkthrough | | Permanent user accounts |

## 3. Architecture

```
Judge view / phones (React + Vite + TypeScript)
            |
            |  HTTPS, sync every 1 second
            v
One Node 24 server (Express)
  - API and rules: the only database writer
  - AI worker: same process, returns suggestions only
            |                         |
            v                         v
SQLite on persistent disk     Speech API (voice to text)
                              LLM (text to fields)
```

- Run **one** server instance only.
- Use an always-on host with a persistent disk. Do not use serverless hosting or a laptop tunnel for the judged link.
- HTTPS is required for phone microphones.
- Keep API keys on the server, never in the browser.

## 4. Judge experience

**Opening the link** creates a private room with sample data. No sign-up or PIN.

**Judge view:** Resident, Coordinator and Responder side by side on a laptop. A QR code opens any role on a phone.

**Guided walkthrough (about 2 minutes).** Every step makes a real API call:

1. A resident in flat 204 asks for help.
2. The coordinator confirms and assigns Team A, which accepts.
3. The resident sends "Ab terrace par hain, paani badh raha hai."
4. The coordinator confirms. Only Team A is alerted.
5. A crew reports "East gate par ped gira hai, van nahi aa sakti." The coordinator confirms.
6. Every open case at the east gate shows the warning. West gate cases do not.

**Try it yourself.** Judges can:

- create any family and need
- type or record their own message
- add an entrance and block it
- edit or reject an AI suggestion
- assign, accept, decline and acknowledge
- reset their room to the sample data

**Label on every screen:** "Demo. Do not enter real personal details. In a real emergency, call 112."

## 5. Database

Every table that holds room data has `room_id`, and every query filters by it.

```sql
CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  ai_calls INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE access_points (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  complex TEXT NOT NULL,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE teams (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  name TEXT NOT NULL,
  capabilities TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE cases (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  label TEXT NOT NULL,
  need TEXT,
  complex TEXT,
  access_point_id TEXT REFERENCES access_points(id),
  status TEXT NOT NULL DEFAULT 'new',
  current_version INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE access_tokens (
  token_hash TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  role TEXT NOT NULL CHECK (role IN ('intake','coordinator','team','resident')),
  team_id TEXT REFERENCES teams(id),
  case_id TEXT REFERENCES cases(id)
);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  event_id TEXT NOT NULL,
  case_id TEXT REFERENCES cases(id),
  original_text TEXT,
  audio_path TEXT,
  transcript TEXT,
  observed_at TEXT,
  received_at TEXT NOT NULL,
  ai_status TEXT NOT NULL DEFAULT 'pending',
  ai_attempts INTEGER NOT NULL DEFAULT 0,
  proposal TEXT,
  review_status TEXT NOT NULL DEFAULT 'pending',
  UNIQUE (room_id, event_id)
);

CREATE TABLE case_versions (
  case_id TEXT NOT NULL REFERENCES cases(id),
  version INTEGER NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  place TEXT,
  condition TEXT,
  source_report_id TEXT REFERENCES reports(id),
  confirmed_at TEXT NOT NULL,
  PRIMARY KEY (case_id, version)
);

CREATE TABLE assignments (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  case_id TEXT NOT NULL REFERENCES cases(id),
  team_id TEXT NOT NULL REFERENCES teams(id),
  status TEXT NOT NULL DEFAULT 'assigned'
);

CREATE TABLE warnings (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  access_point_id TEXT NOT NULL REFERENCES access_points(id),
  transport_mode TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  version INTEGER NOT NULL DEFAULT 1,
  source_report_id TEXT REFERENCES reports(id),
  observed_at TEXT
);

CREATE TABLE acks (
  assignment_id TEXT NOT NULL REFERENCES assignments(id),
  item_type TEXT NOT NULL CHECK (item_type IN ('case','warning')),
  item_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  acked_at TEXT NOT NULL,
  PRIMARY KEY (assignment_id, item_type, item_id, version)
);
```

### Who still needs a warning?

Calculate this each time. Do not store it. New families and teams are then included automatically.

```sql
SELECT a.id AS assignment_id, a.team_id, w.id AS warning_id
FROM warnings w
JOIN cases c
  ON c.access_point_id = w.access_point_id AND c.room_id = w.room_id
JOIN assignments a
  ON a.case_id = c.id AND a.status IN ('assigned','accepted','on_site')
LEFT JOIN acks k
  ON k.assignment_id = a.id AND k.item_type = 'warning'
 AND k.item_id = w.id AND k.version = w.version
WHERE w.room_id = :room
  AND w.status IN ('confirmed','needs_recheck')
  AND c.status <> 'closed'
  AND k.assignment_id IS NULL;
```

Household updates use the same idea: compare the case's `current_version` with the team's acknowledgement.

## 6. API

Access comes from a random token in the link or QR code. The server reads the room and role from the token, never from the request body.

| Endpoint | Who | Purpose |
|---|---|---|
| `POST /api/rooms` | Anyone | Create a room, return role links |
| `POST /api/rooms/reset` | Coordinator | Restore sample data in this room |
| `POST /api/reports` | All roles | Send text or audio |
| `GET /api/sync` | All roles | Return only what this role may see |
| `POST /api/reports/:id/review` | Coordinator | Confirm, edit or reject |
| `POST /api/access-points` | Coordinator | Add an entrance |
| `POST /api/assignments` | Coordinator | Assign a team |
| `PATCH /api/assignments/:id` | Team | Accept, decline, on site, outcome |
| `PATCH /api/cases/:id` | Coordinator | Set entrance, mark unreachable, close |
| `POST /api/warnings` | Coordinator | Add a warning manually |
| `PATCH /api/warnings/:id` | Coordinator | Mark for recheck or clear |
| `POST /api/acks` | Team | Acknowledge a specific version |

A first report creates a case and returns a private resident link. That link shows the status and sends follow-ups.

### Sample `sync` response for a team

Agree on this in the first hour so the frontend can start with sample data.

```json
{
  "role": "team",
  "team": { "id": "t1", "name": "Team A" },
  "assignments": [
    {
      "id": "a1",
      "status": "accepted",
      "case": {
        "id": "c1",
        "label": "Family B",
        "need": "evacuation",
        "entrance": "East gate",
        "version": 2,
        "place": "Terrace",
        "condition": "Water rising",
        "previousPlace": "Flat 204",
        "needsAck": true
      },
      "warnings": [
        {
          "id": "w1",
          "version": 1,
          "text": "East gate: van access blocked, other modes unknown",
          "observedAt": null,
          "needsAck": true
        }
      ]
    }
  ]
}
```

## 7. AI step

1. Save the report first. The coordinator can see it straight away.
2. For audio, send a mono PCM WAV of up to 25 seconds to the speech API.
3. Send the text, current case details and this room's entrance list to the LLM.
4. Validate the result with Zod. Check that the entrance ID exists in this room.
5. Save it as a suggestion. The coordinator confirms, edits or rejects it.

**Fields to extract** (null when unknown):

```json
{
  "kind": "new_request | household_update | access_report | unclear",
  "need": null,
  "place": null,
  "condition": null,
  "accessPointId": null,
  "transportMode": null,
  "accessStatus": null,
  "timePhrase": null,
  "uncertain": true,
  "supportingPhrases": []
}
```

- Keep to the speech provider's rate limit.
- Cap AI calls per room to protect the quota.
- On restart, rerun reports where `ai_status` is `pending`.
- If AI fails, show "AI unavailable, fill manually." Never show a prepared answer as live.

## 8. Rules the code must enforce

1. The same `event_id` in a room is stored once and gets the same reply.
2. Only a confirmed review creates a new case version.
3. Old or undated reports are flagged. They never change a case automatically.
4. A review sends the version it was based on. If the case has changed since, return 409 and refresh.
5. Accepting an assignment acknowledges the current case version. Warnings still need their own acknowledgement.
6. A van being blocked says nothing about foot or boat access.
7. Warnings are cleared by a person only.
8. If a case has no confirmed entrance and its complex has a warning, show "Entrance unknown, check manually."
9. Similar messages are never merged automatically.
10. Silence never means safe. Unreachable cases stay visible.

**Case status:** new → reviewed → assigned → accepted → on site → outcome reported → closed.
Side statuses: more assistance needed, unreachable. If a team declines, the case returns to reviewed.

## 9. Work split

Assumes two people. Ananya has about 67% of the hours.

| Ananya: backend and AI | Hours |
|---|---|
| Setup, schema with rooms, deployment, API key check | 2 |
| Rooms, reports, review, assignments, sync, status | 5 |
| Versions, warnings, acknowledgements, adding entrances | 3 |
| Speech API and LLM | 2.5 |
| Room reset and AI limits | 1 |
| Testing and fixes | 1.5 |
| **Total** | **15** |

| Teammate: frontend | Hours |
|---|---|
| Resident form and status page | 1.5 |
| Coordinator screen | 2.5 |
| Responder screen | 1 |
| Voice recording and WAV conversion | 1 |
| Judge view with QR code | 0.5 |
| Guided walkthrough | 0.5 |
| Demo script and polish | 0.5 |
| **Total** | **7.5** |

## 10. Timeline

| Hour | Ananya | Teammate | Done when |
|---|---|---|---|
| 0–2 | Setup, deployment, API key check | Screens with sample JSON | Link opens on a phone; one WAV passes through Speech API and LLM |
| 2–7 | Main text flow | Resident and coordinator screens | A typed report reaches an accepting team |
| 7–8 | Break | Break | |
| 8–11 | Both alert types, add entrance | Responder screen | **Both alerts work with typed text** |
| 11–17 | Sleep | Sleep | |
| 17–19.5 | Speech API and LLM | Voice recording, judge view | A phone recording becomes a suggestion |
| 19.5–20.5 | Reset and AI limits | Walkthrough | Two rooms stay separate |
| 20.5–22 | Testing and fixes | Testing and demo script | **Feature freeze at hour 22** |
| 22–24 | Buffer and rehearsal | Buffer and backup video | Demo runs twice without a problem |

**If we fall behind, cut in this order:**

1. Offline queue and map
2. In-browser recording (upload a WAV instead)
3. QR code (use the judge view on one laptop)
4. Voice (typed messages, keep the LLM)

Never cut the two alert types, judge rooms or live editing.

## 11. Tests before the freeze

**Judge test,** done by someone who has not seen the app:

- [ ] Create a family with a new name and need
- [ ] Add a new entrance and block it
- [ ] Move the family using their own Hindi or Hinglish sentence
- [ ] Refresh the page and find everything still there
- [ ] Repeat in a second room, with no mixing between rooms

**System test:**

- [ ] Sending the same report twice creates one record
- [ ] A late "flat 204" message does not move the family back from the terrace
- [ ] West gate teams do not get the east gate warning
- [ ] A family added after the warning still gets it
- [ ] A reassigned team sees the latest version and open warnings
- [ ] One team's acknowledgement does not clear another team's alert
- [ ] A team cannot see another team's families
- [ ] With AI switched off, the coordinator can still finish the whole flow
- [ ] Restarting the server loses nothing

## 12. What we can and cannot claim

**Say:** "Changes reach the affected teams, and every alert shows who has seen it."

**Do not say:** that it saves lives, makes rescue faster, is the first of its kind, or connects to 112 or NDRF. None of this has been tested or built.

## 13. Main risks

| Risk | What to do |
|---|---|
| The speech API or LLM is not yet tested end to end | Test in hours 0–2 |
| Venue internet is weak | Carry a phone hotspot and a backup video |
| Many judges use AI at once | Queue requests, show "AI is reading…", allow manual entry |
| Hosting loses data on restart | Check the persistent disk by redeploying in hour 2 |

## First five things to do

1. Agree on the API and sample `sync` JSON.
2. Create the repo and deploy an empty page over HTTPS.
3. Send one real phone recording through the speech API, then the LLM.
4. Create the database with one seeded room.
5. Build one typed report from submission to team acceptance.
