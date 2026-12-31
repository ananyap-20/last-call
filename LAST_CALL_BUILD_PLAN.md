# LAST CALL: Build Plan for Both of Us

24-hour build. The database, API details and code rules are in `LAST_CALL_PLAN.md`.

- **Person A (Ananya):** backend and AI, 15 hours
- **Person B (teammate):** frontend, 7.5 hours

"Speech API" and "LLM" below mean whichever providers we choose.

## Together first (30 minutes, inside hours 0–2)

- [ ] Agree on the sample `sync` JSON in `LAST_CALL_PLAN.md`
- [ ] Create one repo: A works only in `/server`, B only in `/client`
- [ ] Put shared types in `/shared/types.ts`, and tell each other before changing it
- [ ] Merge at the end of every block, not at the end of the day

```
last-call/
  client/    Person B: React screens
  server/    Person A: API, database, AI
  shared/    types.ts, agreed together
```

## Person A: backend and AI

**First task:** deploy the empty app and test the AI keys.

| Hour | Build | Done when |
|---|---|---|
| 0–2 | Express, SQLite schema, seeded room, live deployment, AI key test | Link opens on a phone and data survives a redeploy |
| 2–4 | Create room, role tokens, `POST /api/reports`, `GET /api/sync` | A typed report shows up in `sync` |
| 4–7 | Review, case versions, assignments, resident status | Report → confirm → assign → accept works |
| 8–9.5 | Household update and acknowledgement | Only that family's team is alerted |
| 9.5–11 | Entrance warnings, add entrance | A family added later still gets the warning |
| 17–19.5 | Speech API, then LLM, then Zod validation | A Hinglish recording becomes a suggestion |
| 19.5–20.5 | Room reset, AI call limit | Two rooms stay separate |
| 20.5–22 | System tests and fixes | All system tests pass |

## Person B: frontend

**First task:** build the resident form with sample JSON.

| Hour | Build | Work | Done when |
|---|---|---|---|
| 0–2 | React app, role routes, resident form and status page | 1.5 h | Works with sample JSON on a phone |
| 2–7 | Coordinator screen: report list, suggestion with edit/confirm/reject, assign, add entrance | 2.5 h | Works with A's real API |
| 8–11 | Responder screen: accept/decline, what changed, warning, acknowledge | 1 h | An alert clears after acknowledging |
| 17–19.5 | Voice recording to WAV | 1 h | A real phone recording uploads |
| 17–19.5 | Judge view and QR code | 0.5 h | Three roles show side by side |
| 19.5–20.5 | Six-step walkthrough using real API calls | 0.5 h | It runs from start to finish |
| 20.5–22 | Demo script and polish | 0.5 h | The demo takes about 2 minutes |

Use spare time to test A's API and fix screens on a real phone.

## Handoffs

| By hour | A gives B | B gives A |
|---|---|---|
| 1 | Sample JSON and types | Confirmation that it covers every screen |
| 4 | Live `reports` and `sync` | Resident form connected |
| 7 | Review and assignment API | Coordinator screen connected |
| 11 | Alerts and acknowledgements | Responder screen connected |
| 18 | Audio upload endpoint | A real WAV from a phone |

## Shared hours

| Hour | What we do |
|---|---|
| 7–8 | Break |
| 11–17 | Sleep |
| 22 | Feature freeze: bug fixes only |
| 22–24 | Two full rehearsals and a backup video |

## Checkpoints

- **Hour 7:** if the main text flow does not work, B stops adding screens and helps A fix it.
- **Hour 11:** if both alerts do not work with typed text, finish them before starting voice.
- **Hour 19.5:** if voice does not work, use typed messages in the demo and move on.

## Not a static demo: check before the freeze

- [ ] No screen shows hardcoded results; sample JSON is removed from the client
- [ ] The walkthrough makes real API calls
- [ ] A judge can create a new family, add an entrance and block it
- [ ] Changes stay after refreshing the page
- [ ] Two judge rooms do not mix
- [ ] If AI fails, the app says so and allows manual entry
