/**
 * Schema migrations, applied in order; `PRAGMA user_version` records how many have run.
 * Never edit a shipped migration — append a new one.
 */
export const MIGRATIONS: string[] = [
  /* 1: initial schema */ `
  CREATE TABLE decks (
    deck_id            TEXT PRIMARY KEY,           -- Arena DeckId
    name               TEXT NOT NULL,
    archetype_override TEXT,
    first_seen         INTEGER,
    last_seen          INTEGER
  );

  CREATE TABLE deck_versions (
    id            INTEGER PRIMARY KEY,
    deck_id       TEXT NOT NULL REFERENCES decks(deck_id),
    version_no    INTEGER NOT NULL,                -- 1, 2, 3… per deck, in order first seen
    hash          TEXT NOT NULL,                   -- of sorted main + side
    arena_version INTEGER,
    name          TEXT NOT NULL,                   -- deck name when this version was seen
    main_json     TEXT NOT NULL,                   -- [{grpId, qty}]
    side_json     TEXT NOT NULL,
    first_seen    INTEGER,
    UNIQUE (deck_id, hash),
    UNIQUE (deck_id, version_no)
  );

  CREATE TABLE matches (
    match_id        TEXT PRIMARY KEY,
    event_id        TEXT,
    format          TEXT NOT NULL,                 -- standard | pioneer | unknown
    deck_version_id INTEGER REFERENCES deck_versions(id),
    opp_user_id     TEXT,
    opp_name        TEXT,
    opp_platform    TEXT,
    outcome         TEXT,                          -- win | loss | draw | NULL (unknown)
    games_won       INTEGER NOT NULL DEFAULT 0,
    games_lost      INTEGER NOT NULL DEFAULT 0,
    started_at      INTEGER,
    ended_at        INTEGER
  );
  CREATE INDEX matches_deck ON matches(deck_version_id);
  CREATE INDEX matches_started ON matches(started_at);

  CREATE TABLE games (
    match_id      TEXT NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
    game_number   INTEGER NOT NULL,
    on_play       INTEGER,                         -- 1 play, 0 draw, NULL unknown
    my_mulligans  INTEGER NOT NULL DEFAULT 0,
    opp_mulligans INTEGER NOT NULL DEFAULT 0,
    outcome       TEXT,
    reason        TEXT,
    turns         INTEGER,
    deck_json     TEXT,                            -- [{grpId, qty}] actually played (post-sideboard)
    started_at    INTEGER,
    ended_at      INTEGER,
    PRIMARY KEY (match_id, game_number)
  );

  CREATE TABLE opp_cards_seen (
    match_id    TEXT NOT NULL REFERENCES matches(match_id) ON DELETE CASCADE,
    game_number INTEGER NOT NULL,
    grp_id      INTEGER NOT NULL,
    card_name   TEXT,
    first_turn  INTEGER,
    PRIMARY KEY (match_id, game_number, grp_id)
  );

  CREATE TABLE rank_snapshots (
    id          INTEGER PRIMARY KEY,
    ts          INTEGER NOT NULL,
    season      INTEGER NOT NULL,
    class       TEXT NOT NULL,
    level       INTEGER NOT NULL,
    step        INTEGER,
    won         INTEGER NOT NULL,
    lost        INTEGER NOT NULL,
    percentile  REAL,
    leaderboard INTEGER
  );
  -- Arena re-logs the same rank at every login; one row per distinct state.
  CREATE UNIQUE INDEX rank_snapshots_state ON rank_snapshots(season, won, lost, class, level, COALESCE(step, -1));

  CREATE TABLE log_cursor (
    path   TEXT PRIMARY KEY,
    inode  INTEGER NOT NULL,
    offset INTEGER NOT NULL
  );

  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Decklist archive (scraped) -------------------------------------------
  CREATE TABLE archetypes (
    id             INTEGER PRIMARY KEY,
    format         TEXT NOT NULL,
    canonical_name TEXT NOT NULL,
    UNIQUE (format, canonical_name)
  );

  CREATE TABLE archetype_aliases (
    alias        TEXT NOT NULL,                    -- normalized (lowercase, trimmed)
    format       TEXT NOT NULL,
    archetype_id INTEGER NOT NULL REFERENCES archetypes(id) ON DELETE CASCADE,
    PRIMARY KEY (alias, format)
  );

  CREATE TABLE source_decks (
    id            INTEGER PRIMARY KEY,
    site          TEXT NOT NULL,
    url           TEXT NOT NULL UNIQUE,
    format        TEXT NOT NULL,
    archetype_raw TEXT,
    archetype_id  INTEGER REFERENCES archetypes(id) ON DELETE SET NULL,
    event_name    TEXT,
    event_date    TEXT,                            -- YYYY-MM-DD
    finish        TEXT,
    player        TEXT,
    fetched_at    INTEGER NOT NULL
  );
  CREATE INDEX source_decks_format_date ON source_decks(format, event_date);

  CREATE TABLE source_deck_cards (
    source_deck_id INTEGER NOT NULL REFERENCES source_decks(id) ON DELETE CASCADE,
    card_name      TEXT NOT NULL,                  -- canonical name (see canonicalCardName)
    qty            INTEGER NOT NULL,
    board          TEXT NOT NULL CHECK (board IN ('main', 'side')),
    PRIMARY KEY (source_deck_id, board, card_name)
  );

  CREATE TABLE sync_runs (
    id          INTEGER PRIMARY KEY,
    site        TEXT NOT NULL,
    format      TEXT NOT NULL,
    started_at  INTEGER NOT NULL,
    finished_at INTEGER,
    decks_added INTEGER NOT NULL DEFAULT 0,
    error       TEXT
  );
  `,
  /* 2: automatic archetype labels for my decks */ `
  ALTER TABLE decks ADD COLUMN archetype_auto TEXT;
  ALTER TABLE decks ADD COLUMN archetype_score REAL;
  `,
  /* 3: opponent archetype per match; cross-site dedupe key for scraped decks */ `
  ALTER TABLE matches ADD COLUMN opp_archetype TEXT;
  ALTER TABLE matches ADD COLUMN opp_archetype_prob REAL;
  ALTER TABLE source_decks ADD COLUMN content_hash TEXT;
  CREATE INDEX source_decks_dedupe ON source_decks(format, content_hash, event_date);
  `,
  /* 4: how far back each site/format has been fully fetched, so syncs backfill and resume */ `
  CREATE TABLE sync_coverage (
    site          TEXT NOT NULL,
    format        TEXT NOT NULL,
    covered_since TEXT NOT NULL,                   -- YYYY-MM-DD: every listed deck from here ...
    covered_until TEXT NOT NULL,                   -- ... through here has been fetched
    PRIMARY KEY (site, format)
  );
  `,
  /* 5: card legality per format (from Scryfall), used by the archive server to drop wrong lists */ `
  CREATE TABLE card_legality (
    name       TEXT PRIMARY KEY,                  -- canonical card name
    standard   TEXT,                              -- Scryfall status: legal / not_legal / banned / restricted; NULL = card unknown
    pioneer    TEXT,
    fetched_at INTEGER NOT NULL
  );
  `,
  /* 6: per-game replay (board snapshot after each action), gzipped JSON of ReplayFrame[] */ `
  CREATE TABLE game_replays (
    match_id    TEXT NOT NULL,                    -- no FK: re-saving a match must not drop its replay
    game_number INTEGER NOT NULL,
    frames      BLOB NOT NULL,
    PRIMARY KEY (match_id, game_number)
  );
  `,
  /* 7: MTGGoldfish archetype labels (from its tournament pages) and where each list's name came from */ `
  CREATE TABLE goldfish_labels (
    url        TEXT PRIMARY KEY,                  -- Goldfish deck URL (the deck page itself is never fetched)
    format     TEXT NOT NULL,
    event_name TEXT,
    event_date TEXT NOT NULL,
    finish     TEXT,
    player     TEXT,
    player_key TEXT NOT NULL,                     -- see playerKey()
    archetype  TEXT NOT NULL
  );
  CREATE INDEX goldfish_labels_match ON goldfish_labels(format, player_key, event_date);
  ALTER TABLE source_decks ADD COLUMN label_source TEXT;  -- NULL: the site's own name; 'goldfish'; 'similar'
  `,
];
