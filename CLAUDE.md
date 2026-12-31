# Last Call: backend and AI

I am Person A. I own the backend and AI. Person B owns the frontend.

- `LAST_CALL_MASTER_PROMPT.md` is the source of truth. Re-read its relevant section before each phase and after any context compaction.
- The other LAST_CALL files are background. If they differ, the master prompt wins.
- Work only in `/server`, `/shared`, `/docs` and root config files. Never create or edit `/client`.
- AI suggests, a person confirms, code decides who is notified. Never hardcode results.
- Every query on room data filters by `room_id`.
- Never print, log or commit keys, tokens or message text.
- Run type checking and all tests before each phase commit. Report honestly what was not tested.
- Ask before pushing, deploying, spending money or deleting existing work.
- Explain things to me in short, simple English.
