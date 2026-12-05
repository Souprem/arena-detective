# Arena Detective — v1 Requirements

A macOS companion app for MTG Arena that reads Arena's `Player.log`
(similar in spirit to the 17lands tracker and Untapped.gg).

## Scope & constraints

- **Platform:** macOS desktop app with an always-on-top overlay. Arena runs on the same Mac.
  - Log: `~/Library/Logs/Wizards Of The Coast/MTGA/Player.log`
  - Requires Arena's **Detailed Logs (Plugin Support)** option (Options → Account).
- **Audience:** personal use for now, all data stored locally. Keep the architecture ready for a
  later public release (signing, auto-update), but don't build that in v1.
- **Formats:** Standard and Pioneer.
- **Match type:** Bo3 only.
- **Development:** on the Mac, against real `Player.log` files. A log-replay mode for testing is desirable.

## Feature 1 — My deck tracking

- Track decks by Arena deck ID. **Each edit creates a new version** under the same deck. Stats show
  the combined total plus a per-version breakdown.
- Stats:
  - Winrate by deck, format and version
  - Winrate on the play vs the draw
  - Mulligan counts
- Rank: current constructed rank/tier, plus a **rank history chart**.
- Each deck gets an **archetype label** by matching it against the archive data. The user can override it.
- **Overlay panel:** the cards left in my library, counting down as cards are drawn, with the odds of drawing each one.

## Feature 2 — Opponent deck detection

- **Data source:** decklists scraped from MTGGoldfish, mtgdecks.net and MTGTop8.
  These are MTGO and paper tournament lists, because Arena doesn't publish decklists.
  - Synced into a local SQLite DB **daily in the background**, plus a manual **"Sync now"** button.
  - Window: the **last ~30 days**, with newer lists weighted more heavily.
  - Archetype names must be normalized across the three sites.
  - Scrape politely (rate-limited), with a separate scraper module per site.
- **Live matching:** as the opponent reveals cards, narrow the candidate lists.
  - Cards seen in game 1 carry over to games 2 and 3. After game 1, sideboard cards count as possible.
- **Overlay panel (opponent):**
  - The most likely **archetypes** with probabilities and, **side by side**, the best-matching **individual lists**
  - **Cards seen so far**, grouped by game
  - **Likely unseen cards:** cards the matching lists usually play, with how often they appear and average copies
  - **Likely sideboard cards** for games 2 and 3

## Overlay layout

Two panels on opposite sides of the screen: my library and the opponent analysis.
Each can be moved, resized and collapsed.

## Tentative technical direction (to be confirmed in planning)

- Electron + TypeScript + React, with SQLite for local storage.
- Card data from Scryfall bulk data. The log identifies cards by Arena ID (`arena_id`/grpId),
  and Scryfall maps those IDs to card names and images.
- Reference implementations for the log format: the 17lands client and other open-source MTGA log parsers.
