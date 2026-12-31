# last-call

Flood relief coordination. When a family moves or an entrance is blocked, only the affected crews are told.

## Run the full app

Needs Node 24.

```bash
npm install
npm run build:client   # builds /client, again after every frontend change
npm start              # http://localhost:3000
```

- `/` is the story page, `/demo.html` is the live response room, `/dev` is the plain test page.
- AI needs keys: copy `.env.example` to `.env`. Without keys, coordinators fill in the details by hand.
- A refresh keeps the same room. A new browser tab opens a new one.

## Check it

```bash
npm run check      # types and backend tests
npm run test:e2e   # the real website, server and database in a browser, with a stand-in AI provider
```

The browser test needs Chromium once: `cd client && npx playwright install chromium`.
To use an installed browser instead, set `BROWSER_CHANNEL=chrome` or `BROWSER_CHANNEL=msedge`.

API: [docs/API.md](docs/API.md) · Hosting: [docs/DEPLOY.md](docs/DEPLOY.md)
