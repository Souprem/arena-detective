# Arena Detective archive server

Scrapes tournament decklists once a day and publishes a small snapshot (~150 KB) that the
Arena Detective app downloads. The server only ever holds scraped decklists, never your matches,
decks or rank.

**Sources:** official MTGO results (mtgo.com: leagues, challenges, qualifiers) and MTGTop8 (adds paper
events). Lists containing cards that were never legal in their format (checked against Scryfall)
are dropped from the snapshot. Lists with cards banned since are kept for tournament history; the
snapshot names those cards and the app leaves such lists out of opponent matching and metagame shares.

## What's in this folder

| File | What it is |
|---|---|
| `arena-archive.mjs` | The whole server in one file. Needs only Node 22.13+ (built-in SQLite). |
| `install.sh` | Installs or upgrades everything (re-run it after copying a new build). |
| `arena-archive-sync.service` / `.timer` | Daily sync at 11:00 UTC (± 30 min). |
| `arena-archive-web.service` | Serves the snapshot read-only on `127.0.0.1:8787`. |

## Install (once)

On your Mac, build the folder and copy it over:

```sh
npm run build:server
scp -r dist/server you@yourserver:~/arena-archive
```

Or build it on the server straight from the repo (needs git and Node 22.13+; skipping the Electron
download keeps the install small):

```sh
git clone https://github.com/Souprem/arena-detective && cd arena-detective
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci
npm run build:server
cp -r dist/server ~/arena-archive
```

On the server:

```sh
cd ~/arena-archive
sudo ./install.sh                 # creates user "arena-archive", /opt + /var/lib dirs, systemd units
sudo tailscale serve --bg 8787    # publish it on your tailnet only, with HTTPS
tailscale serve status            # shows the address, e.g. https://yourserver.tail1234.ts.net
```

The first sync starts right away in the background and takes 30–60 minutes (sites are scraped
slowly on purpose). Follow it with `journalctl -fu arena-archive-sync`.

Then in the app: **Archive → Archive server**, enter the address from `tailscale serve status`
(e.g. `yourserver.tail1234.ts.net`) and press Save. The app checks it right away, then every
6 hours. Clearing the field switches back to scraping on the Mac.

> No `tailscale serve`? Bind the web service to the server's Tailscale IP instead:
> `sudo systemctl edit arena-archive-web` and add
> `[Service]` / `Environment=ARENA_ARCHIVE_HOST=100.x.y.z`, then
> `sudo systemctl restart arena-archive-web` and use `http://100.x.y.z:8787` in the app.
> Either way nothing is exposed outside your tailnet.

## Day to day

```sh
sudo -u arena-archive node /opt/arena-archive/arena-archive.mjs status   # last snapshot, per-source errors
systemctl list-timers arena-archive-sync                                  # next run
journalctl -u arena-archive-sync --since today                            # last run's log
sudo systemctl start arena-archive-sync                                   # run a sync now
curl -s localhost:8787/health                                             # 200 if a snapshot is < 2 days old
```

`status` exits non-zero when the snapshot is more than 48 hours old, so it can drive any
monitoring you like. The app also shows a warning when the snapshot it has is over 2 days old.

## Archetype names

Names follow MTGGoldfish. Each sync reads Goldfish's tournament pages (the labels only; its deck
pages are never fetched). MTGO lists take the name Goldfish gave the same player's deck at that
event, and every other list takes the name of the Goldfish-named lists it most resembles. Pass
`--no-labels` to skip reading Goldfish; labels already stored still apply.

## Upgrade

Build again on the Mac, copy the folder, re-run `sudo ./install.sh`. The database and published
files in `/var/lib/arena-archive` are kept.

## Layout on the server

```
/opt/arena-archive/arena-archive.mjs       program
/var/lib/arena-archive/archive.db          scraped lists, sync history, card legality cache
/var/lib/arena-archive/public/manifest.json   version, build time, checksum, per-source status
/var/lib/arena-archive/public/archive.json.gz the snapshot
```

## Running it by hand

```sh
node arena-archive.mjs sync  --data ./data                 # scrape + publish into ./data/public
node arena-archive.mjs build --data ./data                 # publish from what's stored
node arena-archive.mjs serve --public ./data/public --port 8787
node arena-archive.mjs sync  --data ./data --site mtgo --format pioneer
```
