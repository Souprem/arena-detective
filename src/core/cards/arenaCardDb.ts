import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface ArenaCard {
  grpId: number;
  name: string;
  set: string;
  isToken: boolean;
  isRebalanced: boolean;
  /** For "A-" rebalanced cards, the original card's grpId. */
  rebalancedFrom: number | null;
  /** For a back face / secondary half (e.g. a disturbed or transformed card), the primary face. */
  frontFace: number | null;
  /** Front face has the Land type. */
  isLand: boolean;
  /** Arena CardType enum values (1 Artifact, 2 Creature, 3 Enchantment, 4 Instant, 5 Land, 8 Planeswalker, 10 Sorcery, 14 Battle). */
  types: number[];
  /** Mana value of the front face (X counts as 0). */
  cmc: number;
}

/** `Enums` row for CardType Land in Arena's card DB. */
const CARD_TYPE_LAND = '5';

/** Known install locations of Arena's `Downloads/Raw` directory on macOS. */
export function defaultArenaRawDirs(): string[] {
  const home = homedir();
  return [
    join(home, 'Library/Application Support/Steam/steamapps/common/MTGA/MTGA_Data/Downloads/Raw'),
    join(home, 'Library/Application Support/com.wizards.mtga/Downloads/Raw'),
    '/Applications/MTGA.app/Contents/Resources/Data/Downloads/Raw',
  ];
}

export function findArenaCardDb(dirs = defaultArenaRawDirs()): string | null {
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const f = readdirSync(dir).find((n) => n.startsWith('Raw_CardDatabase_') && n.endsWith('.mtga'));
    if (f) return join(dir, f);
  }
  return null;
}

/**
 * Loads grpId -> card info from Arena's bundled SQLite card DB.
 * The DB is shipped with (and updated by) the client, so it always covers the cards in the log.
 */
export function loadArenaCards(dbPath: string): Map<number, ArenaCard> {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT c.GrpId AS grpId,
                (SELECT l.Loc FROM Localizations_enUS l WHERE l.LocId = c.TitleId ORDER BY l.Formatted LIMIT 1) AS name,
                c.ExpansionCode AS setCode, c.IsToken AS isToken, c.IsRebalanced AS isRebalanced,
                c.RebalancedCardGrpId AS rebalancedFrom,
                c.IsPrimaryCard AS isPrimary, c.LinkedFaceGrpIds AS linkedFaces, c.Types AS types,
                c.OldSchoolManaText AS mana
         FROM Cards c`,
      )
      .all() as Array<{
      grpId: number;
      name: string | null;
      setCode: string | null;
      isToken: number;
      isRebalanced: number;
      rebalancedFrom: number | null;
      isPrimary: number;
      linkedFaces: string | null;
      types: string | null;
      mana: string | null;
    }>;
    const primary = new Set(rows.filter((r) => r.isPrimary).map((r) => r.grpId));
    const out = new Map<number, ArenaCard>();
    for (const r of rows) {
      if (!r.name) continue;
      out.set(r.grpId, {
        grpId: r.grpId,
        name: stripMarkup(r.name),
        set: r.setCode ?? '',
        isToken: !!r.isToken,
        isRebalanced: !!r.isRebalanced,
        rebalancedFrom: r.isRebalanced && r.rebalancedFrom ? r.rebalancedFrom : null,
        frontFace: r.isPrimary ? null : primaryLinkedFace(r.linkedFaces, primary),
        isLand: String(r.types ?? '').split(',').includes(CARD_TYPE_LAND),
        types: String(r.types ?? '').split(',').filter(Boolean).map(Number),
        cmc: manaValue(r.mana),
      });
    }
    return out;
  } finally {
    db.close();
  }
}

/** Mana value from Arena's mana text, e.g. "o2oUoU" = 4, "oXoR" = 1. */
export function manaValue(text: string | null): number {
  if (!text) return 0;
  let n = 0;
  for (const sym of text.split('o').filter(Boolean)) {
    if (/^\d+$/.test(sym)) n += Number(sym);
    else if (!/^[XYZ]$/.test(sym)) n += 1;
  }
  return n;
}

function primaryLinkedFace(linked: string | null, primary: Set<number>): number | null {
  if (!linked) return null;
  for (const part of linked.split(',')) {
    const id = Number(part);
    if (primary.has(id)) return id;
  }
  return null;
}

/** Maps any face's grpId to its primary face's grpId (identity for ordinary cards). */
export function frontFaceResolver(cards: Map<number, ArenaCard>): (grpId: number) => number {
  return (grpId) => cards.get(grpId)?.frontFace ?? grpId;
}

/** Arena localization strings sometimes contain tags like <nobr> or <i>. */
function stripMarkup(s: string): string {
  return s.replace(/<[^>]+>/g, '').trim();
}

/**
 * Canonical name used to compare Arena cards with scraped (paper/MTGO) decklists:
 * drops the "A-" rebalanced prefix and keeps only the front face.
 */
export function canonicalCardName(name: string): string {
  return name
    .normalize('NFC')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/^A-/, '')
    .split(' // ')[0]!
    .trim();
}
