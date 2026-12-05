<img src="assets/icon.svg" width="64" height="64" alt="">

# Arena Detective

Created in [T3 Code](https://t3.codes).

## Development

Requires Node 24+, and MTG Arena with **Detailed Logs (Plugin Support)** enabled.

```sh
npm install
npm run dev          # launch the app
npm test             # unit tests (sanitized log fixtures in tests/fixtures)
npm run replay       # replay your Player-prev.log + Player.log and print matches
npm run replay -- path/to/Player.log --check-library --verbose
npm run sanitize-log -- <in.log> tests/fixtures/<name>.log.gz --match <matchId-prefix>
npm run smoke        # build, boot Electron, print pipeline status, quit
npm run sync-archive -- <db> --max 15   # small archive sync from the CLI
npm run build:server # bundle the archive server into dist/server (see server/README.md)
```

## Decklist archive

The archive (last 30 days of tournament lists, used to guess opponents' decks) comes from official
MTGO results and MTGTop8. Either the app scrapes them itself once a day, or an archive server does
it and the app downloads a snapshot every 6 hours: set **Archive → Archive server** (or
`ARENA_DETECTIVE_ARCHIVE_SERVER`). Setting up the server: [server/README.md](server/README.md).

See [docs/requirements.md](docs/requirements.md) and [docs/plan.md](docs/plan.md).
