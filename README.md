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
```

See [docs/requirements.md](docs/requirements.md) and [docs/plan.md](docs/plan.md).
