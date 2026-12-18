import type { GreAnnotation, GreGameObject, GreGameState, GreZone } from '../log/types';

/**
 * Turn-by-turn replay of one game, built from the GRE state stream: after each meaningful
 * action (land, spell, attack, damage, death...) we keep a full snapshot of the visible board.
 * Snapshots are self-contained so the viewer can jump to any step.
 */

export type ReplaySeat = 'me' | 'opp';
export type ZoneKind = 'hand' | 'library' | 'battlefield' | 'graveyard' | 'exile' | 'stack' | 'other';

/** What a spell, ability or attack points at: a player, or a card by instance id. */
export type ReplayTarget = { seat: ReplaySeat } | { id: number; grpId: number | null };

export interface ReplayCard {
  /** Instance id (stable within a zone; changes when a card moves). */
  id: number;
  grpId: number;
  tapped?: boolean;
  attacking?: boolean;
  blocking?: boolean;
  token?: boolean;
  power?: number;
  toughness?: number;
  /** Combat damage marked this turn. */
  damage?: number;
  sick?: boolean;
  /** WUBRG letters. */
  colors?: string;
  /** Blockers: instance ids of the attackers they block. */
  blocks?: number[];
  /** Attackers aimed at a planeswalker or battle (not a player). */
  attackTarget?: number;
}

export interface ReplaySide {
  life: number | null;
  handCount: number;
  /** grpIds in hand; only known for my side. */
  hand: number[];
  library: number;
  lands: ReplayCard[];
  permanents: ReplayCard[];
  graveyard: number[];
  exile: number[];
}

export interface StackItem {
  id: number;
  seat: ReplaySeat | null;
  grpId: number;
  /** An ability of `grpId` rather than the spell itself. */
  ability?: boolean;
  targets?: ReplayTarget[];
}

export type ReplayAction =
  | { kind: 'turn'; seat: ReplaySeat | null; turn: number }
  | { kind: 'keep'; seat: ReplaySeat; cards: number }
  | { kind: 'move'; seat: ReplaySeat | null; grpId: number | null; category: string; from: ZoneKind; to: ZoneKind; targets?: ReplayTarget[] }
  | { kind: 'attack'; seat: ReplaySeat | null; grpIds: number[] }
  | { kind: 'block'; seat: ReplaySeat | null; grpIds: number[] }
  | { kind: 'damage'; seat: ReplaySeat | null; grpId: number | null; target: ReplaySeat | number; amount: number }
  | { kind: 'life'; seat: ReplaySeat; amount: number }
  | { kind: 'token'; seat: ReplaySeat | null; grpId: number }
  /** A spell or ability on the stack chose its targets (abilities, or spells whose cast step has passed). */
  | { kind: 'target'; seat: ReplaySeat | null; grpId: number | null; ability: boolean; targets: ReplayTarget[] }
  | { kind: 'gameOver'; winner: ReplaySeat | null; reason: string | null };

export interface ReplayFrame {
  turn: number;
  active: ReplaySeat | null;
  phase: string | null;
  step: string | null;
  actions: ReplayAction[];
  me: ReplaySide;
  opp: ReplaySide;
  stack: StackItem[];
}

const ZONE_KIND: Record<string, ZoneKind> = {
  ZoneType_Hand: 'hand',
  ZoneType_Library: 'library',
  ZoneType_Battlefield: 'battlefield',
  ZoneType_Graveyard: 'graveyard',
  ZoneType_Exile: 'exile',
  ZoneType_Stack: 'stack',
};

/** Zone-transfer categories that update the previous step instead of starting a new one. */
const MINOR_CATEGORIES = new Set(['Resolve', 'Surveil', 'Scry', 'Shuffle']);
const ATTACKING = new Set(['AttackState_Attacking', 'AttackState_Declared']);
const BLOCKING = new Set(['BlockState_Blocking']);

const COLORS: Record<string, string> = { CardColor_White: 'W', CardColor_Blue: 'U', CardColor_Black: 'B', CardColor_Red: 'R', CardColor_Green: 'G' };

const detailInt = (a: GreAnnotation, key: string) => a.details?.find((d) => d.key === key)?.valueInt32?.[0];
const detailStr = (a: GreAnnotation, key: string) => a.details?.find((d) => d.key === key)?.valueString?.[0];

export class ReplayRecorder {
  readonly frames: ReplayFrame[] = [];
  private life = new Map<number, number>();
  private mulligans = new Map<number, number>();
  private turn = 0;
  private active: number | null = null;
  private phase: string | null = null;
  private step: string | null = null;
  private attackers = new Set<number>();
  private blockers = new Set<number>();
  private kept = false;
  private over = false;
  /** Instance id -> grpId for every card we have seen, so moves can name cards that left view. */
  private known = new Map<number, number>();
  /** Spell/ability instance id -> what it targets (from TargetSpec annotations). */
  private targets = new Map<number, ReplayTarget[]>();
  /** Cast actions by stack instance id, so targets chosen after the cast can still be attached. */
  private casts = new Map<number, Extract<ReplayAction, { kind: 'move' }>>();

  constructor(private readonly mySeat: () => number | null) {}

  private seat(s: number | null | undefined): ReplaySeat | null {
    const me = this.mySeat();
    if (s === null || s === undefined || me === null) return null;
    return s === me ? 'me' : 'opp';
  }

  /** Call after the tracker has applied `gs` to its zone and object maps. */
  apply(gs: GreGameState, zones: Map<number, GreZone>, objects: Map<number, GreGameObject>): void {
    if (this.over) return;
    for (const p of gs.players ?? []) {
      if (p.lifeTotal !== undefined) this.life.set(p.systemSeatNumber, p.lifeTotal);
      if (p.mulliganCount !== undefined) this.mulligans.set(p.systemSeatNumber, p.mulliganCount);
    }
    for (const o of gs.gameObjects ?? []) if (o.grpId > 0) this.known.set(o.instanceId, o.grpId);
    const t = gs.turnInfo;
    if (t?.phase) this.phase = t.phase;
    if (t?.step !== undefined || t?.phase) this.step = t.step ?? null;
    if (t?.activePlayer !== undefined) this.active = t.activePlayer;

    const actions: ReplayAction[] = [];
    let minorOnly = true;
    const push = (a: ReplayAction, minor = false) => {
      actions.push(a);
      if (!minor) minorOnly = false;
    };

    if (t?.turnNumber !== undefined && t.turnNumber > this.turn) {
      if (!this.kept) {
        this.kept = true;
        const me = this.mySeat();
        for (const [s, n] of this.mulligans) {
          const seat = this.seat(s);
          if (seat) push({ kind: 'keep', seat, cards: 7 - n });
        }
        if (!this.mulligans.size && me !== null) push({ kind: 'keep', seat: 'me', cards: 7 });
      }
      this.turn = t.turnNumber;
      push({ kind: 'turn', seat: this.seat(this.active), turn: this.turn });
    }

    const zoneKind = (id: number | undefined) => ZONE_KIND[zones.get(id ?? -1)?.type ?? ''] ?? 'other';
    const grpOf = (id: number | undefined): number | null => {
      if (id === undefined) return null;
      const o = objects.get(id);
      if (o && o.grpId > 0 && !o.isFacedown) return o.type === 'GameObjectType_Ability' ? (o.objectSourceGrpId ?? null) : o.grpId;
      return this.known.get(id) ?? null;
    };
    const ownerOf = (id: number | undefined) => {
      const o = objects.get(id ?? -1);
      return this.seat(o?.controllerSeatId ?? o?.ownerSeatId);
    };
    const isPlayer = (id: number) => id === 1 || id === 2;

    const anns = gs.annotations ?? [];
    /** Spells/abilities that gained targets in this state. */
    const newlyTargeted = new Set<number>();
    for (const a of [...anns, ...(gs.persistentAnnotations ?? [])]) {
      if (!a.type?.includes('AnnotationType_TargetSpec') || a.affectorId === undefined) continue;
      const list = this.targets.get(a.affectorId) ?? [];
      for (const id of a.affectedIds ?? []) {
        const t: ReplayTarget | null = isPlayer(id) ? (this.seat(id) ? { seat: this.seat(id)! } : null) : { id, grpId: grpOf(id) };
        if (t && !list.some((x) => sameTarget(x, t))) {
          list.push(t);
          newlyTargeted.add(a.affectorId);
        }
      }
      this.targets.set(a.affectorId, list);
    }
    const castsThisState = new Set<number>();
    const damaged = new Set<number>();
    for (const a of anns) {
      const types = a.type ?? [];
      if (types.includes('AnnotationType_ZoneTransfer')) {
        const category = detailStr(a, 'category') ?? 'Move';
        const from = zoneKind(detailInt(a, 'zone_src'));
        const destZone = zones.get(detailInt(a, 'zone_dest') ?? -1);
        const to = ZONE_KIND[destZone?.type ?? ''] ?? 'other';
        for (const id of a.affectedIds ?? []) {
          // Mulligan shuffles and the like: cards going back into a library aren't news.
          const minor =
            MINOR_CATEGORIES.has(category) ||
            (to === 'library' && !this.kept) ||
            // The draw-step draw joins the turn's opening step.
            (category === 'Draw' && this.step === 'Step_Draw');
          const seat = ownerOf(id) ?? this.seat(destZone?.ownerSeatId);
          const move: Extract<ReplayAction, { kind: 'move' }> = { kind: 'move', seat, grpId: grpOf(id), category, from, to };
          if (category === 'CastSpell') {
            castsThisState.add(id);
            this.casts.set(id, move);
            const t = this.targets.get(id);
            if (t?.length) move.targets = t;
          }
          push(move, minor);
        }
      } else if (types.includes('AnnotationType_DamageDealt')) {
        const amount = detailInt(a, 'damage') ?? 0;
        for (const id of a.affectedIds ?? []) {
          const target = isPlayer(id) ? this.seat(id) : grpOf(id);
          if (target === null || !amount) continue;
          if (isPlayer(id)) damaged.add(id);
          push({ kind: 'damage', seat: ownerOf(a.affectorId), grpId: grpOf(a.affectorId), target, amount });
        }
      } else if (types.includes('AnnotationType_TokenCreated')) {
        for (const id of a.affectedIds ?? []) {
          const g = grpOf(id);
          if (g) push({ kind: 'token', seat: ownerOf(id), grpId: g });
        }
      }
    }
    // Targets chosen after the fact: a spell's cast step gets them (and is redrawn with the arrows);
    // a triggered/activated ability gets a step of its own.
    let patchLast = false;
    for (const id of newlyTargeted) {
      if (castsThisState.has(id)) continue;
      const list = this.targets.get(id)!;
      const cast = this.casts.get(id);
      if (cast) {
        cast.targets = list;
        if (this.frames.at(-1)?.actions.includes(cast)) patchLast = true;
        continue;
      }
      const o = objects.get(id);
      push({ kind: 'target', seat: ownerOf(id), grpId: grpOf(id), ability: o?.type === 'GameObjectType_Ability', targets: list });
    }

    // Life changes not explained by damage (lifegain, drain, paying life).
    for (const a of anns) {
      if (!a.type?.includes('AnnotationType_ModifiedLife')) continue;
      const amount = detailInt(a, 'life') ?? 0;
      for (const id of a.affectedIds ?? []) {
        const seat = this.seat(id);
        if (seat && amount && !(amount < 0 && damaged.has(id))) push({ kind: 'life', seat, amount });
      }
    }

    // Attackers / blockers declared since the last state.
    const onField = (o: GreGameObject) => zones.get(o.zoneId)?.type === 'ZoneType_Battlefield';
    const nowAttacking = new Set<number>();
    const nowBlocking = new Set<number>();
    for (const o of objects.values()) {
      if (!onField(o)) continue;
      if (o.attackState && ATTACKING.has(o.attackState)) nowAttacking.add(o.instanceId);
      if (o.blockState && BLOCKING.has(o.blockState)) nowBlocking.add(o.instanceId);
    }
    const declared = (now: Set<number>, before: Set<number>, kind: 'attack' | 'block') => {
      const bySeat = new Map<ReplaySeat | null, number[]>();
      for (const id of now) {
        if (before.has(id)) continue;
        const s = ownerOf(id);
        const g = grpOf(id);
        if (g) bySeat.set(s, [...(bySeat.get(s) ?? []), g]);
      }
      for (const [seat, grpIds] of bySeat) push({ kind, seat, grpIds });
    };
    declared(nowAttacking, this.attackers, 'attack');
    declared(nowBlocking, this.blockers, 'block');
    this.attackers = nowAttacking;
    this.blockers = nowBlocking;

    if (gs.gameInfo?.stage === 'GameStage_GameOver') {
      this.over = true;
      const games = (gs.gameInfo.results ?? []).filter((r) => r.scope === 'MatchScope_Game');
      const r = games[games.length - 1];
      const winner = r?.winningTeamId !== undefined ? this.seat(r.winningTeamId) : null;
      push({ kind: 'gameOver', winner, reason: r?.reason ?? null });
    }

    const last = this.frames.at(-1);
    if (!actions.length && patchLast && last) {
      Object.assign(last, this.snapshot(zones, objects));
      return;
    }
    // Nothing new, or only pre-game mulligan shuffling.
    if (!actions.length || (!this.kept && minorOnly)) return;
    const snap = this.snapshot(zones, objects);
    // Keep a targeted spell's step (it shows the arrows) instead of folding its resolution into it.
    const lastHasTargets = !!last?.stack.some((x) => x.targets?.length);
    if (last && minorOnly && last.turn === this.turn && !lastHasTargets) {
      Object.assign(last, snap, { actions: [...last.actions, ...actions] });
      return;
    }
    this.frames.push({ ...snap, actions });
  }

  private snapshot(zones: Map<number, GreZone>, objects: Map<number, GreGameObject>): Omit<ReplayFrame, 'actions'> {
    const me = this.mySeat();
    const side = (seatNo: number | null): ReplaySide => ({
      life: seatNo === null ? null : (this.life.get(seatNo) ?? null),
      handCount: 0,
      hand: [],
      library: 0,
      lands: [],
      permanents: [],
      graveyard: [],
      exile: [],
    });
    const oppSeat = me === null ? null : me === 1 ? 2 : 1;
    const sides: Record<ReplaySeat, ReplaySide> = { me: side(me), opp: side(oppSeat) };
    const stack: StackItem[] = [];

    for (const z of zones.values()) {
      const kind = ZONE_KIND[z.type];
      if (!kind) continue;
      const ids = z.objectInstanceIds ?? [];
      const objs = ids.map((id) => objects.get(id)).filter((o): o is GreGameObject => !!o);
      if (kind === 'stack') {
        // Top of stack first, as Arena lists it.
        for (const o of objs) {
          const ability = o.type === 'GameObjectType_Ability';
          const grpId = ability ? (o.objectSourceGrpId ?? 0) : o.grpId;
          if (grpId <= 0) continue;
          const item: StackItem = { id: o.instanceId, seat: this.seat(o.controllerSeatId ?? o.ownerSeatId), grpId };
          if (ability) item.ability = true;
          const t = this.targets.get(o.instanceId);
          if (t?.length) item.targets = t;
          stack.push(item);
        }
        continue;
      }
      if (kind === 'battlefield') {
        for (const o of objs) {
          if (!isPermanent(o)) continue;
          const s = this.seat(o.controllerSeatId ?? o.ownerSeatId);
          if (!s) continue;
          const c: ReplayCard = { id: o.instanceId, grpId: o.grpId };
          if (o.isTapped) c.tapped = true;
          if (o.attackState && ATTACKING.has(o.attackState)) c.attacking = true;
          if (o.blockState && BLOCKING.has(o.blockState)) c.blocking = true;
          if (o.type === 'GameObjectType_Token') c.token = true;
          if (o.hasSummoningSickness) c.sick = true;
          if (o.damage) c.damage = o.damage;
          const colors = (o.color ?? []).map((x) => COLORS[x] ?? '').join('');
          if (colors) c.colors = colors;
          if (c.blocking && o.blockInfo?.attackerIds?.length) c.blocks = o.blockInfo.attackerIds;
          const at = o.attackInfo?.targetId;
          if (c.attacking && at !== undefined && at !== 1 && at !== 2) c.attackTarget = at;
          const isLand = o.cardTypes?.includes('CardType_Land') && !o.cardTypes.includes('CardType_Creature');
          if (o.power?.value !== undefined && o.cardTypes?.includes('CardType_Creature')) {
            c.power = o.power.value;
            c.toughness = o.toughness?.value;
          }
          (isLand ? sides[s].lands : sides[s].permanents).push(c);
        }
        continue;
      }
      const s = this.seat(z.ownerSeatId);
      if (!s) continue;
      if (kind === 'hand') {
        sides[s].handCount = ids.length;
        if (s === 'me') sides[s].hand = objs.filter(isVisibleCard).map((o) => o.grpId);
      } else if (kind === 'library') sides[s].library = ids.length;
      else if (kind === 'graveyard') sides[s].graveyard = objs.filter(isVisibleCard).map((o) => o.grpId);
      else if (kind === 'exile') sides[s].exile = objs.filter(isVisibleCard).map((o) => o.grpId);
    }
    return { turn: this.turn, active: this.seat(this.active), phase: this.phase, step: this.step, me: sides.me, opp: sides.opp, stack };
  }
}

function sameTarget(a: ReplayTarget, b: ReplayTarget): boolean {
  return 'seat' in a ? 'seat' in b && a.seat === b.seat : 'id' in b && a.id === b.id;
}

function isVisibleCard(o: GreGameObject): boolean {
  return (o.type === 'GameObjectType_Card' || o.type === 'GameObjectType_Token') && o.grpId > 0 && !o.isFacedown;
}

function isPermanent(o: GreGameObject): boolean {
  return (o.type === 'GameObjectType_Card' || o.type === 'GameObjectType_Token') && o.grpId > 0;
}
