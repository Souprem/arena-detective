# Arena Detective — v1 Implementation Plan

Companion to [requirements.md](requirements.md). Based on the requirements plus a survey of real
`Player.log` / `Player-prev.log` files on the dev Mac (Arena via Steam, Detailed Logs enabled,
Dec 2026 client).

## 1. What the logs actually give us

Findings from the local logs, which drive the design below.

| Need | Log source | Notes |
|---|---|---|
| Which event / format | `==> EventJoin`, `EventSetDeckV3` (`EventName`), and `eventId` in `matchGameRoomStateChangedEvent.reservedPlayers` | Bo3 ranked: `Traditional_Ladder` (Standard), `Traditional_Explorer_Ladder` (Explorer). Bo3 unranked: `Constructed_BestOf3`. |
| Bo3 filter | `gameInfo.matchWinCondition == "MatchWinCondition_Best2of3"` | Also present on every game state. |
| My deck + version | `==> DeckUpsertDeckV3`, `==> EventSetDeckV3`: `DeckId`, `Name`, `Attributes.Version`, `MainDeck`/`Sideboard` as `{cardId, quantity}` | **Don't trust the deck's `Format` attribute**: a deck played in Explorer was tagged `Historic`. Format comes from the event. |
| Deck for game 1 | `GREMessageType_ConnectResp.connectResp.deckMessage.deckCards/sideboardCards` | Flat grpId list. |
| Post-sideboard deck (G2/G3) | Client message `ClientMessageType_SubmitDeckResp.submitDeckResp.deck` (pretty-printed, multi-line JSON) | The server's `SubmitDeckReq` only echoes the previous deck. |
| My seat | `ConnectResp.systemSeatIds`, and `reservedPlayers[].userId/systemSeatId/teamId` | Opponent name and platform are also there. |
| Play/draw | `turnInfo.activePlayer` when `turnNumber == 1` | Per game. |
| Mulligans | `gameStateMessage.players[].mulliganCount` | |
| Game result | `gameInfo.stage == "GameStage_GameOver"`, `results[]` with `winningTeamId` and `reason` | |
| Match result | `matchGameRoomStateChangedEvent` with `stateType == MatchCompleted` and `finalMatchResult.resultList` | Has per-game and per-match results. |
| Library contents | Library zone (`ZoneType_Library`) `objectInstanceIds` (count) + my `gameObjects` (grpId by instance) | Diff-based game state; instance ids change (`AnnotationType_ObjectIdChanged`). |
| Opponent cards seen | `gameObjects` with `ownerSeatId == opp`, `type == GameObjectType_Card` | Must ignore abilities/tokens and map printings to card names. |
| Rank | `<== RankGetCombinedRankInfo` → `constructedClass/Level/MatchesWon/Lost`, `SeasonOrdinal` | Logged at login and after each match. Good enough for a history chart. |
| Timestamps | `"timestamp": "<ms epoch>"` on GRE/match-room messages | |

Format details:

- Log entries are a header line (`[UnityCrossThreadLogger]==> Foo {json}` or `<== Foo(id)`) and
  then a JSON body, which may sit on the same line or the next. GRE messages are single-line JSON.
  Unity stack-trace noise is interleaved and has to be skipped.
- Header timestamps are mixed. Bare headers (`[UnityCrossThreadLogger]12/5/2026 12:54:20 AM`) are
  **UTC**. Headers followed by `: Match to …` are **local time** and are ignored. Message
  `timestamp` fields are either epoch ms or **.NET ticks**.
- **Card faces:** a transformed or disturbed card reports its *back face* grpId (e.g. Lunarch
  Veteran → Luminous Phantom). Map these to the primary face with `IsPrimaryCard` +
  `LinkedFaceGrpIds` from the Arena card DB, or library counts drift.
- `Player.log` is truncated when Arena starts and the old one moves to `Player-prev.log`. The
  tailer must detect truncation and inode changes.
- **Card names, offline:** Arena ships a SQLite card DB at
  `~/Library/Application Support/Steam/steamapps/common/MTGA/MTGA_Data/Downloads/Raw/Raw_CardDatabase_*.mtga`
  (`Cards` + `Localizations_enUS`, ~27.7k grpIds, plus `AltToBasePrintings`). It's always in sync
  with the client, so it's the **primary grpId → name source**. Scryfall bulk data is secondary:
  images, oracle text, legality. The path differs for non-Steam installs, so it needs to be
  configurable.
- **Privacy:** logs contain user ids, Steam id and player names. Fixtures committed to the repo
  must be sanitized (see M1).

## 2. Decisions & assumptions (please confirm)

1. **"Pioneer" = Arena's Explorer queue.** Arena has no Pioneer queue, and the logs show
   `Traditional_Explorer_Ladder`. Opponent matching uses scraped MTGO/paper Pioneer lists. Lists
   that rely on cards not on Arena get down-weighted, but not dropped (Arena players play close
   approximations).
2. **Stack:** Electron + TypeScript + React (via `electron-vite`), **`node:sqlite`** (built into
   Electron 45 / Node 24; no native module to rebuild or sign), Vitest, and Recharts for charts.
   No ORM; plain SQL migrations.
3. **Deck version identity** = Arena `DeckId` + hash of the sorted main/sideboard. A new version is
   created whenever the hash changes, regardless of Arena's own `Version` counter (which we also
   store).
4. **Unranked Bo3** (`Constructed_BestOf3`) is tracked, and its format is inferred from deck
   legality. If that's ambiguous, it's labelled "Unknown".

## 3. Architecture

```
┌──────────────── Electron main process ────────────────┐
│ LogTailer ─▶ LogParser ─▶ MatchStateMachine ─▶ DB     │
│                               │      (node:sqlite)    │
│                               ▼                       │
│                     LiveState (IPC push) ──────────┐  │
│ CardDb (Arena SQLite + Scryfall)                    │  │
│ SyncScheduler ─▶ utilityProcess: scrapers ─▶ DB     │  │
└─────────────────────────────────────────────────────┼──┘
        ▼ IPC (typed, contextBridge)                   ▼
  Main window (React)          Overlay windows ×2 (React)
  decks/stats/rank/sync        my library · opponent analysis
```

- **`src/core/`**: pure TS with no Electron imports (parser, state machine, matching, odds).
  Fully unit-testable, and reused by the replay CLI.
- **LogTailer:** polls file size every ~250 ms (more reliable than `fs.watch` on macOS for
  appended files). Persists `{inode, offset}` so restarts resume, and re-reads from 0 on
  truncation. On first run it backfills `Player-prev.log` and then `Player.log`.
- **LogParser:** a line stream turns into typed events: `EventJoin`, `DeckSet`, `DeckUpsert`,
  `RankInfo`, `MatchRoomState`, `GreMessage[]`. Unknown events are ignored.
- **MatchStateMachine:** holds the current match/game, applies diff game states (zones +
  objects by instance id, honouring `ObjectIdChanged`), and emits `GameStarted`, `CardRevealed`,
  `LibraryChanged`, `GameEnded` and `MatchEnded`. It is idempotent: matches are keyed by
  `matchId`, so replaying a log twice doesn't duplicate data.
- **Overlay windows:** frameless, transparent, `alwaysOnTop` at level `screen-saver`, with
  `setVisibleOnAllWorkspaces(true, {visibleOnFullScreen: true})` so they sit over fullscreen
  Arena. Position, size and collapsed state are persisted per panel. Click-through is toggled by
  hotkey.
- **Scrapers** run in an Electron `utilityProcess`, so a slow scrape never blocks the tailer.
- Keep `appId`, a hardened-runtime-ready build config and an update-channel abstraction in place,
  but don't implement signing or auto-update (per requirements).

## 4. Data model (SQLite)

```
decks(deck_id PK, name, archetype_override, created_at)
deck_versions(id PK, deck_id FK, hash UNIQUE, arena_version, main_json, side_json, first_seen)
matches(match_id PK, event_id, format, deck_version_id FK, opp_name, opp_platform,
        result, started_at, ended_at, rank_before_json, rank_after_json)
games(match_id FK, game_number, on_play BOOL, my_mulligans, opp_mulligans,
      result, reason, turns, submitted_deck_json, PK(match_id, game_number))
opp_cards_seen(match_id, game_number, card_name, first_turn, PK(...))
rank_snapshots(id PK, ts, season, class, level, won, lost)
cards(grp_id PK, name, base_grp_id, set_code, is_token, type_line, scryfall_id, image_uri)
-- archive
source_decks(id PK, site, url UNIQUE, format, archetype_raw, archetype_id FK, event_name,
             event_date, finish, fetched_at)
source_deck_cards(source_deck_id FK, card_name, qty, board CHECK(board IN ('main','side')))
archetypes(id PK, format, canonical_name)
archetype_aliases(alias, format, archetype_id FK, PK(alias, format))
sync_runs(id PK, site, started_at, finished_at, decks_added, error)
log_cursor(path PK, inode, offset)
```

## 5. Opponent matching algorithm

Inputs: the seen card names `S` (G1 cards carry over), the game number `g`, and candidate lists
`L` for the format from the last 30 days.

- Recency prior: `w(L) = exp(-age_days / 10)`.
- Likelihood: `P(S | L) = Π_{c∈S} (c ∈ pool(L) ? 1 : ε)`, with `ε ≈ 0.02` so off-list flex cards
  don't zero a list out. Here `pool(L)` is the main deck in G1, and main ∪ side in G2/G3. Seeing
  more copies of a card than `L` plays counts as a miss.
- Posterior `p(L) ∝ w(L)·P(S|L)`. An archetype's probability is the sum of its lists' posteriors.
  The UI shows the top archetypes and, next to them, the top individual lists.
- **Likely unseen cards:** for each card in the top lists that isn't in `S`, compute the
  posterior-weighted inclusion rate and the average copies.
- **Likely sideboard cards:** the same, over sideboards, shown for G2/G3.
- Before anything is seen (or only basics), show the format meta share using the prior.
- Basic lands and Arena-only rebalanced (`A-`) names are normalized before matching.

My library odds: deck minus known-zone cards, with library size taken from the zone count. For
each card name, P(next draw) = `k/N`, and P(within n draws) is hypergeometric (n = 1..3, toggle).

My deck's archetype label: the same likelihood, using the full main deck against archive lists,
with the top archetype taken at a similarity threshold. Otherwise "Unknown"; the user can override.

## 6. Scraping

One module per site behind `interface Scraper { listRecent(format, since): DeckRef[]; fetchDeck(ref): RawDeck }`.

- **MTGGoldfish:** tournament/metagame pages for the format, then the plain-text deck download per deck.
- **MTGTop8:** format event listing, then the MTGO-format deck export.
- **mtgdecks.net:** format/date listing, then the deck page or export.
- Politeness: 1 request per 3 s per site with jitter, an honest User-Agent, `robots.txt` honoured,
  ETag/Last-Modified caching, and incremental sync (stop paging once we hit known URLs).
- Normalization: lowercase/strip the raw name, apply the alias table (seeded by hand per format,
  e.g. "Rakdos Midrange" = "BR Midrange"), and add new aliases from the UI. Unmapped names go into
  a review list in the UI and fall back to their raw name.
- Each site gets a saved HTML fixture and a parser unit test, so breakage shows up as a failing
  test.
- ⚠️ Check each site's ToS before shipping publicly. For personal use, low-rate scraping is the
  plan.

## 7. Milestones

| # | Milestone | Done when |
|---|---|---|
| **M0** ✅ | Scaffold: electron-vite + React + TS, node:sqlite, Vitest, typed IPC skeleton (ESLint/Prettier and DB migrations still to add, with M3) | `npm run dev` opens a window; `npm test` passes |
| **M1** ✅ | Log ingestion: tailer, parser, state machine; **replay CLI** (`npm run replay -- <log> [--speed 10x]`) feeding the same pipeline; fixture sanitizer script | Replaying the local logs yields correct matches/games (3 Bo3 matches in current log: verify results, play/draw, mulligans against what you remember) |
| **M2** 🟡 | Card DB: Arena SQLite reader ✅ + Scryfall bulk download (weekly) — still to do | Every grpId in the local logs resolves to a name |
| **M3** | Persistence + stats: decks/versions, matches/games, rank snapshots; main window with deck list, combined + per-version winrate, play/draw, mulligans, rank history chart | Dashboard is correct for the replayed logs |
| **M4** | My library overlay | Live during a real match: counts tick down on draws, G2/G3 use the sideboarded deck |
| **M5** | Archive: scrapers ×3, normalization, daily schedule + "Sync now", sync status UI | 30 days of Standard + Pioneer lists in DB; parser tests green |
| **M6** | Opponent overlay: matching engine + panel (archetypes ∥ lists, seen cards by game, likely unseen, likely sideboard) | Replay of a logged match narrows to the right archetype |
| **M7** | Archetype labels for my decks + override; overlay polish (move/resize/collapse persistence, click-through hotkey) | v1 feature-complete |

M1, M2 and M5 are independent and can be built in parallel after M0.

## 8. Testing

- Unit tests on `src/core` from sanitized log fixtures (one full Bo3 match per scenario:
  win/loss, play/draw, mulligan, concede, sideboarding).
- Replay mode is the main integration test. It runs the live pipeline against a log at an
  accelerated speed and writes to a throwaway DB.
- Scraper parsers are tested against saved HTML. The live network is never hit in tests.

## 9. Progress log

- **2026-12-04:** M0 + M1 done; Arena card DB reader done. Replaying both local logs gives
  7 matches (4 Bo1, 3 Bo3) with results, play/draw, mulligans, opponent cards and 8 rank
  snapshots. Library tracking agrees with the game's library count in 1342/1342 board states.
  Two sanitized Bo3 fixtures are in `tests/fixtures/`, with 18 tests passing.
  `npm run smoke` boots Electron and ingests the logs.

- **2026-12-04 (later):** M2–M7 non-UI work done: storage and stats, scrapers (MTGTop8 and
  mtgdecks.net working; MTGGoldfish decklists are robots-disallowed and Cloudflare-blocked, so it's
  off by default), cross-site dedupe, archetype normalization, background sync in a utility
  process, opponent matching with a "not in archive" hypothesis, and deck and opponent labels.
  UI is built: the app is option A "Cockpit", the overlays are option 01 "Instrument Panel".
  A sample sync of 60 lists correctly identified one opponent (Dimir Mission) and left the two
  decks it couldn't explain unlabelled. A full first sync takes about 2 hours; daily syncs take
  a few minutes. 83 tests pass.

## 10. Open questions

1. Confirm "Pioneer" means the Explorer queue (§2.1).
2. Should Bo1 matches be ignored entirely, or stored but hidden? (Proposal: ignore for v1.)
3. Is the log-dir / card-DB path auto-detection plus a manual override in Settings enough for
   non-Steam installs later? (Proposal: yes.)
