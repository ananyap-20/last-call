# How to deploy Last Call

Nothing is deployed yet. These steps **cost money** and make the app public, so do them only when you are ready.

## What the server needs

| Need | Why |
|---|---|
| Exactly **one** server, always on | SQLite is one file, and the AI worker runs inside the server |
| A **persistent disk** at `DATA_DIR` | Without it, every deploy or restart deletes all rooms and recordings |
| **HTTPS** | Browsers block the microphone on plain `http://` (only `localhost` is allowed) |

Do not use serverless hosting (for example Vercel functions). Do not run two copies.

## 1. Try the production version on your computer

```bash
npm ci
npm start
```

Open http://localhost:3000/dev. If `client/dist` exists, the website is at http://localhost:3000/.
Restart the server after you build the website for the first time.

Or with Docker:

```bash
docker build -t last-call .
docker run --rm -p 3000:3000 -v last-call-data:/var/data last-call
```

The Docker build also builds `/client` when `client/package.json` exists.
It then needs `client/package-lock.json` and a `build` script that writes to `client/dist`.

## 2. Deploy on Render

`render.yaml` has all the settings.

1. Push this repo to GitHub (a private repo is fine).
2. In Render: **New > Blueprint**, then choose the repo.
3. Render asks for six values: `SPEECH_BASE_URL`, `SPEECH_API_KEY`, `SPEECH_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`.
   Paste them there, never into the repo. If you leave out a group of three, that part runs in manual mode.
4. **Check the monthly price on the screen** (one paid server and a 1 GB disk). Then confirm.
5. When it is live, do the checks below.

Automatic deploys are off, so a push during the demo cannot restart the server. To update: **Manual Deploy**.
Each deploy stops the app for some seconds. Rooms and data stay.

Another host works too: use the `Dockerfile`, one copy only, a disk at `/var/data`, `DATA_DIR=/var/data`, and `/api/health` as the health check.

## 3. Check it after deploying

1. `https://YOUR-ADDRESS/api/health` shows `"ok":true`. `speech` and `llm` are `true` if you added keys. This only means the keys are **set**, not that they work.
2. Open `/dev`, create a room, and send one text report and one voice report.
3. Restart the service in Render, then refresh `/dev`. The room must still be there. If it is gone, the disk is not connected.
4. Open the site on a phone and test the microphone.

## Settings

| Variable | Meaning |
|---|---|
| `PORT` | Most hosts set this for you |
| `DATA_DIR` | Folder for the database and recordings. Must be on the disk |
| `ALLOWED_ORIGINS` | Only needed if the website is on a **different** address. Comma separated |
| `TRUST_PROXY` | How many proxies are in front of the server. `1` on most hosts |
| `ROOMS_PER_HOUR_PER_IP` | New rooms per visitor address per hour (60) |
| `AI_CALLS_PER_ROOM` | AI calls allowed per room (40) |
| `AI_CALLS_PER_HOUR` | AI calls allowed per hour for all rooms together (600). Lower it to limit your bill |

`TRUST_PROXY=1` was not tested on a real host. If people see "Too many requests" when creating rooms, the host may have more than one proxy, so everyone shares one address. Raise `ROOMS_PER_HOUR_PER_IP` for a quick fix.

## Before the demo

- When less than 200 MB of disk is free, new rooms and recordings are refused. Typed reports still work.
- Rooms are deleted after 48 hours. Create the demo room on the same day.
- Test on the venue Wi-Fi.
- `/dev` is public. It has no secrets, but anyone can use it to create a demo room.
