# Start here

1. Open this `last-call` folder in Claude Code.
2. Optional now, needed for AI: copy `.env.example` to `.env` and fill in the keys. Never paste keys into the chat. If Claude Code runs in the cloud, add them in its environment settings instead.
3. Send this message:

> Read CLAUDE.md and LAST_CALL_MASTER_PROMPT.md fully, then execute Phase 1 to Phase 9 in order. Do not stop between phases unless the master prompt tells you to. Work only on my backend share and never touch /client.

If it stops midway, send:

> Continue from the first unfinished phase in LAST_CALL_MASTER_PROMPT.md. Check the git log and run the tests first.

After Phase 1, send Person B `shared/types.ts`, `docs/API.md` and `docs/samples/`.
After Phase 5, open `/dev` and test it yourself.
