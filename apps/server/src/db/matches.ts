import { randomUUID } from 'node:crypto'
import { sql, type Transaction } from 'kysely'
import { isLevel, legacyLevel, LEGACY_LEVELS, type BotLevel, type Difficulty } from '@mahjong/bots'
import { handSeed, HANDS_PER_MATCH, isRuleSet, normalizeHouseRules, placements, RULE_SETS, type Action, type HouseRules, type Player, type RuleSet } from '@mahjong/engine'
import {
  LEADERBOARD_MIN_MATCHES,
  type HandSummary,
  type HistoryPage,
  type LeaderboardEntry,
  type MatchDetail,
  type MatchSummary,
  type PlayerStats,
  type RatingChange,
  type RuleStats,
  type SoloResult,
  type SoloStats,
} from '@mahjong/protocol'
import type { Db } from './db'
import type { Database } from './schema'
import { displayRating, initialSkill, rateMatch, type Skill } from './rating'

/** Everything the server knows about an online match that just ended. */
export type OnlineMatchRecord = {
  id: string
  rules: RuleSet
  /** House rules the match started with; each hand records its own. */
  house: HouseRules
  seed: number
  startedAt: Date
  endedAt: Date
  hands: HandSummary[]
  /** Every action of each hand, in order. */
  actions: Action[][]
  scores: number[]
  /** Per player: who held the seat at the end, and whether they held it, signed in, all match. */
  players: { userId: string | null; name: string; avatar: number | null; bot: boolean; level: BotLevel | null; fullMatch: boolean }[]
}

type Tx = Transaction<Database>

/** Who among a match's players gets rated: signed in for the whole match, each account once. */
export function ratedPlayers(players: OnlineMatchRecord['players']): number[] {
  const ids = players.map((p) => (p.fullMatch && !p.bot ? p.userId : null))
  const seats = ids.flatMap((id, p) => (id !== null && ids.indexOf(id) === ids.lastIndexOf(id) ? [p] : []))
  return seats.length >= 2 ? seats : []
}

/** House rules of uploaded hands are untrusted: each is normalized for the match's rule set. */
async function insertHands(trx: Tx, matchId: string, rules: RuleSet, seed: number, hands: HandSummary[], actions: Action[][] | null) {
  if (hands.length === 0) return
  await trx
    .insertInto('match_hands')
    .values(
      hands.map((h) => ({
        match_id: matchId,
        hand_index: h.handIndex,
        dealer: h.dealer,
        prevailing_wind: h.prevailingWind,
        seed: handSeed(seed, h.handIndex),
        result: JSON.stringify(h.outcome),
        player_deltas: h.deltas,
        actions: actions ? JSON.stringify(actions[h.handIndex] ?? []) : null,
        house_rules: h.house ? JSON.stringify(normalizeHouseRules(rules, h.house)) : null,
      })),
    )
    .execute()
}

/**
 * Store a finished online match and, if at least two signed-in players played all of it, update
 * their ratings. Safe to call again for the same match (retries): nothing is stored or rated twice.
 * Returns each rated account's rating change.
 */
export async function recordOnlineMatch(db: Db, rec: OnlineMatchRecord): Promise<Map<string, RatingChange>> {
  return db.transaction().execute(async (trx) => {
    const rated = ratedPlayers(rec.players)
    const inserted = await trx
      .insertInto('matches')
      .values({
        id: rec.id,
        kind: 'online',
        rule_set: rec.rules,
        house_rules: JSON.stringify(normalizeHouseRules(rec.rules, rec.house)),
        difficulty: null,
        rated: rated.length > 0,
        client_key: null,
        started_at: rec.startedAt,
        ended_at: rec.endedAt,
      })
      .onConflict((oc) => oc.column('id').doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!inserted) return ratingChanges(trx, rec.id, rec.rules)

    const places = placements(rec.scores)
    // Accounts that no longer exist (deleted meanwhile) are kept as names only.
    const accounts = [...new Set(rec.players.flatMap((p) => (p.userId ? [p.userId] : [])))]
    const known = new Set(
      accounts.length ? (await trx.selectFrom('profiles').select('user_id').where('user_id', 'in', accounts).execute()).map((r) => r.user_id) : [],
    )
    await trx
      .insertInto('match_players')
      .values(
        rec.players.map((p, i) => ({
          match_id: rec.id,
          player: i,
          user_id: p.userId && known.has(p.userId) ? p.userId : null,
          name: p.name,
          avatar: p.avatar,
          bot: p.bot,
          bot_level: p.level,
          final_score: rec.scores[i]!,
          placement: places[i]!,
          full_match: p.fullMatch,
        })),
      )
      .execute()
    await insertHands(trx, rec.id, rec.rules, rec.seed, rec.hands, rec.actions)

    const ratedIds = rated.map((p) => rec.players[p]!.userId!).filter((id) => known.has(id))
    if (ratedIds.length < 2) return new Map()
    const ratedSeats = rated.filter((p) => known.has(rec.players[p]!.userId!))
    const rows = await trx.selectFrom('ratings').selectAll().where('rule_set', '=', rec.rules).where('user_id', 'in', ratedIds).forUpdate().execute()
    const current = new Map(rows.map((r) => [r.user_id, { mu: r.mu, sigma: r.sigma } as Skill]))
    const before = ratedIds.map((id) => current.get(id) ?? initialSkill())
    const after = rateMatch(before, placements(ratedSeats.map((p) => rec.scores[p]!)))
    for (const [i, userId] of ratedIds.entries()) {
      const first = places[ratedSeats[i]!] === 1 ? 1 : 0
      await trx
        .insertInto('ratings')
        .values({ user_id: userId, rule_set: rec.rules, mu: after[i]!.mu, sigma: after[i]!.sigma, matches: 1, firsts: first, updated_at: rec.endedAt })
        .onConflict((oc) =>
          oc.columns(['user_id', 'rule_set']).doUpdateSet({
            mu: after[i]!.mu,
            sigma: after[i]!.sigma,
            matches: sql`ratings.matches + 1`,
            firsts: sql`ratings.firsts + ${first}`,
            updated_at: rec.endedAt,
          }),
        )
        .execute()
      await trx
        .insertInto('rating_history')
        .values({ match_id: rec.id, user_id: userId, rule_set: rec.rules, mu_before: before[i]!.mu, sigma_before: before[i]!.sigma, mu_after: after[i]!.mu, sigma_after: after[i]!.sigma })
        .execute()
    }
    return ratingChanges(trx, rec.id, rec.rules)
  })
}

async function ratingChanges(db: Db | Tx, matchId: string, rules: RuleSet): Promise<Map<string, RatingChange>> {
  const rows = await db.selectFrom('rating_history').selectAll().where('match_id', '=', matchId).execute()
  return new Map(
    rows.map((r) => [r.user_id, { rules, before: displayRating({ mu: r.mu_before, sigma: r.sigma_before }), after: displayRating({ mu: r.mu_after, sigma: r.sigma_after }) }]),
  )
}

// ---------------------------------------------------------------------------
// Solo matches

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)
const isPlayer = (n: unknown): n is Player => isInt(n) && n >= 0 && n <= 3

/** A drawn hand moves no points, except Singapore bites (paid even when nobody wins). */
function validHand(h: unknown, index: number, rules: RuleSet): h is HandSummary {
  if (typeof h !== 'object' || h === null) return false
  const hand = h as Partial<HandSummary>
  const d = hand.deltas
  if (hand.handIndex !== index || !isPlayer(hand.dealer) || !['E', 'S', 'W', 'N'].includes(hand.prevailingWind as string)) return false
  if (!Array.isArray(d) || d.length !== 4 || !d.every(isInt) || d.reduce((a, b) => a + b, 0) !== 0) return false
  const o = hand.outcome as Record<string, unknown> | undefined
  if (o?.type === 'drawn') return rules === 'sg' || d.every((x) => x === 0)
  if (o?.type !== 'win' || !isPlayer(o.winner) || !(o.from === null || isPlayer(o.from)) || !isInt(o.total) || !isInt(o.flowerPoints)) return false
  const fans = o.fans
  return Array.isArray(fans) && fans.length <= 40 && fans.every((f) => typeof f?.id === 'string' && f.id.length <= 64 && isInt(f.points) && isInt(f.count))
}

/** Levels of an uploaded match's three bots (apps from before levels name one difficulty for all), or null if invalid. */
function soloLevels(r: Partial<SoloResult>): BotLevel[] | null {
  if (r.botLevels !== undefined) return Array.isArray(r.botLevels) && r.botLevels.length === 3 && r.botLevels.every(isLevel) ? r.botLevels : null
  const level = legacyLevel(r.difficulty)
  return level === null ? null : [level, level, level]
}

/** Whether an uploaded solo match is well-formed and self-consistent. Its hands can't be checked against a wall the server never saw. */
export function validSoloResult(r: unknown, now = Date.now()): r is SoloResult {
  if (typeof r !== 'object' || r === null) return false
  const s = r as Partial<SoloResult>
  if (!isRuleSet(s.rules) || !soloLevels(s)) return false
  if (!isInt(s.seed) || s.seed < 0 || s.seed >= 2 ** 32) return false
  if (!isInt(s.startedAt) || !isInt(s.endedAt) || s.startedAt > s.endedAt || s.endedAt > now + 86_400_000 || s.startedAt < Date.UTC(2025, 0, 1)) return false
  if (!Array.isArray(s.hands) || s.hands.length !== HANDS_PER_MATCH || !s.hands.every((h, i) => validHand(h, i, s.rules!))) return false
  if (!Array.isArray(s.scores) || s.scores.length !== 4) return false
  return s.scores.every((score, p) => score === s.hands!.reduce((sum, h) => sum + h.deltas[p]!, 0))
}

/**
 * Store a solo match for the player who played it (always player 0). Uploading the same match
 * again changes nothing. Never touches ratings.
 */
export async function recordSoloMatch(db: Db, userId: string, r: unknown): Promise<boolean> {
  if (!validSoloResult(r)) return false
  const levels = soloLevels(r)!
  const profile = await db.selectFrom('profiles').select(['display_name', 'avatar']).where('user_id', '=', userId).executeTakeFirst()
  if (!profile) return false
  await db.transaction().execute(async (trx) => {
    const id = randomUUID()
    const inserted = await trx
      .insertInto('matches')
      .values({
        id,
        kind: 'solo',
        rule_set: r.rules,
        house_rules: JSON.stringify(normalizeHouseRules(r.rules, r.house)),
        difficulty: null,
        rated: false,
        client_key: `${userId}:${r.seed}`,
        started_at: new Date(r.startedAt),
        ended_at: new Date(r.endedAt),
      })
      .onConflict((oc) => oc.column('client_key').doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!inserted) return
    const places = placements(r.scores)
    await trx
      .insertInto('match_players')
      .values(
        r.scores.map((score, p) => ({
          match_id: id,
          player: p,
          user_id: p === 0 ? userId : null,
          name: p === 0 ? profile.display_name : '',
          avatar: p === 0 ? profile.avatar : null,
          bot: p !== 0,
          bot_level: p === 0 ? null : levels[p - 1]!,
          final_score: score,
          placement: places[p]!,
          full_match: p === 0,
        })),
      )
      .execute()
    await insertHands(trx, id, r.rules, r.seed, r.hands, null)
  })
  return true
}

// ---------------------------------------------------------------------------
// Reading history, stats and rankings

type MatchRow = { id: string; kind: 'online' | 'solo'; rule_set: RuleSet; house_rules: unknown; difficulty: string | null; rated: boolean; ended_at: Date; player: number }

async function summaries(db: Db, userId: string, rows: MatchRow[]): Promise<MatchSummary[]> {
  if (rows.length === 0) return []
  const ids = rows.map((r) => r.id)
  const players = await db.selectFrom('match_players').selectAll().where('match_id', 'in', ids).orderBy('player').execute()
  const history = await db.selectFrom('rating_history').selectAll().where('match_id', 'in', ids).where('user_id', '=', userId).execute()
  return rows.map((m) => {
    const change = history.find((h) => h.match_id === m.id)
    return {
      id: m.id,
      kind: m.kind,
      rules: m.rule_set,
      house: normalizeHouseRules(m.rule_set, m.house_rules),
      rated: m.rated,
      endedAt: m.ended_at.getTime(),
      you: m.player as Player,
      players: players
        .filter((p) => p.match_id === m.id)
        .map((p) => ({ name: p.name, avatar: p.avatar, bot: p.bot, level: p.bot ? (p.bot_level ?? legacyLevel(m.difficulty)) : null, userId: p.user_id, score: p.final_score, placement: p.placement })),
      ratingChange: change
        ? displayRating({ mu: change.mu_after, sigma: change.sigma_after }) - displayRating({ mu: change.mu_before, sigma: change.sigma_before })
        : null,
    }
  })
}

function yourMatches(db: Db, userId: string) {
  return db
    .selectFrom('matches as m')
    .innerJoin('match_players as mp', 'mp.match_id', 'm.id')
    .select(['m.id', 'm.kind', 'm.rule_set', 'm.house_rules', 'm.difficulty', 'm.rated', 'm.ended_at', 'mp.player'])
    .where('mp.user_id', '=', userId)
}

/** Your matches, newest first, `limit` at a time. */
export async function history(db: Db, userId: string, opts: { before?: number; limit?: number } = {}): Promise<HistoryPage> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50)
  let q = yourMatches(db, userId)
  if (typeof opts.before === 'number' && Number.isFinite(opts.before)) q = q.where('m.ended_at', '<', new Date(opts.before))
  const rows = await q.orderBy('m.ended_at', 'desc').orderBy('m.id').limit(limit + 1).execute()
  return { matches: await summaries(db, userId, rows.slice(0, limit)), more: rows.length > limit }
}

/** One of your matches, hand by hand; null if it isn't yours (or doesn't exist). */
export async function matchDetail(db: Db, userId: string, matchId: string): Promise<MatchDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(matchId)) return null
  const row = await yourMatches(db, userId).where('m.id', '=', matchId).executeTakeFirst()
  if (!row) return null
  const [summary] = await summaries(db, userId, [row])
  const hands = await db.selectFrom('match_hands').selectAll().where('match_id', '=', matchId).orderBy('hand_index').execute()
  return {
    ...summary!,
    hands: hands.map((h) => ({
      handIndex: h.hand_index,
      house: normalizeHouseRules(row.rule_set, h.house_rules),
      dealer: h.dealer as Player,
      prevailingWind: h.prevailing_wind as HandSummary['prevailingWind'],
      outcome: h.result as HandSummary['outcome'],
      deltas: h.player_deltas,
    })),
  }
}

/** Your place on a rule set's leaderboard, or null until you have enough rated matches. */
export async function rankOf(db: Db, userId: string, rules: RuleSet): Promise<number | null> {
  const mine = await db.selectFrom('ratings').selectAll().where('user_id', '=', userId).where('rule_set', '=', rules).executeTakeFirst()
  if (!mine || mine.matches < LEADERBOARD_MIN_MATCHES) return null
  const ahead = await db
    .selectFrom('ratings')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('rule_set', '=', rules)
    .where('matches', '>=', LEADERBOARD_MIN_MATCHES)
    .where(sql<boolean>`mu - 3 * sigma > ${mine.mu - 3 * mine.sigma}`)
    .executeTakeFirstOrThrow()
  return Number(ahead.n) + 1
}

export async function stats(db: Db, userId: string): Promise<PlayerStats> {
  const online: RuleStats[] = []
  for (const rules of RULE_SETS) {
    const agg = await db
      .selectFrom('matches as m')
      .innerJoin('match_players as mp', 'mp.match_id', 'm.id')
      .select((eb) => [
        eb.fn.countAll<number>().as('n'),
        sql<number>`count(*) filter (where mp.placement = 1)`.as('firsts'),
        sql<number | null>`avg(mp.placement)`.as('avg'),
      ])
      .where('mp.user_id', '=', userId)
      .where('m.kind', '=', 'online')
      .where('m.rule_set', '=', rules)
      .executeTakeFirstOrThrow()
    const r = await db.selectFrom('ratings').selectAll().where('user_id', '=', userId).where('rule_set', '=', rules).executeTakeFirst()
    online.push({
      rules,
      rating: r ? displayRating(r) : null,
      rank: await rankOf(db, userId, rules),
      ratedMatches: r?.matches ?? 0,
      matches: Number(agg.n),
      firsts: Number(agg.firsts),
      avgPlacement: agg.avg === null ? null : Number(agg.avg),
    })
  }

  return { online, solo: await soloStats(db, userId) }
}

/** Solo stats are grouped by the average level of the match's bots. `difficulty` is what older apps show for the group. */
const LEVEL_GROUPS: Pick<SoloStats, 'minLevel' | 'maxLevel' | 'difficulty'>[] = [
  { minLevel: 1, maxLevel: 5, difficulty: 'beginner' },
  { minLevel: 6, maxLevel: 10, difficulty: 'easy' },
  { minLevel: 11, maxLevel: 15, difficulty: 'medium' },
  { minLevel: 16, maxLevel: 20, difficulty: 'hard' },
]

async function soloStats(db: Db, userId: string): Promise<SoloStats[]> {
  const named = Object.entries(LEGACY_LEVELS) as [Difficulty, BotLevel][]
  // Each solo match with the average level of its bots; matches from before levels count at their name's level.
  const solo = sql`
    select m.id, mp.player, mp.placement, mp.final_score,
      (select round(avg(coalesce(b.bot_level, case m.difficulty ${sql.join(named.map(([name, level]) => sql`when ${name} then ${sql.lit(level)}`), sql` `)} end)))::int
        from match_players b where b.match_id = m.id and b.bot) as level
    from matches m
    join match_players mp on mp.match_id = m.id and mp.user_id = ${userId}
    where m.kind = 'solo'`
  const totals = await sql<{ level: number; n: number; firsts: number; points: number }>`
    with solo as (${solo})
    select level, count(*)::int as n, (count(*) filter (where placement = 1))::int as firsts, sum(final_score)::int as points
    from solo group by level`.execute(db)
  const best = await sql<{ level: number; result: { total: number; fans: { id: string }[] } }>`
    with solo as (${solo})
    select distinct on (solo.level) solo.level, h.result
    from solo join match_hands h on h.match_id = solo.id
    where h.result->>'type' = 'win' and (h.result->>'winner')::int = solo.player
    order by solo.level, (h.result->>'total')::int desc`.execute(db)
  return LEVEL_GROUPS.flatMap((group) => {
    const inGroup = (r: { level: number }) => r.level >= group.minLevel && r.level <= group.maxLevel
    const rows = totals.rows.filter(inGroup)
    if (rows.length === 0) return []
    const sum = (key: 'n' | 'firsts' | 'points') => rows.reduce((total, r) => total + r[key], 0)
    const top = best.rows.filter(inGroup).sort((a, b) => b.result.total - a.result.total)[0]
    return [{
      ...group,
      matches: sum('n'),
      firsts: sum('firsts'),
      avgScore: Math.round(sum('points') / sum('n')),
      best: top ? { total: top.result.total, fans: top.result.fans.map((f) => f.id) } : null,
    }]
  })
}

/** Top players of a rule set with enough rated matches, best first. */
export async function leaderboard(db: Db, rules: RuleSet, limit = 100): Promise<LeaderboardEntry[]> {
  const rows = await db
    .selectFrom('ratings as r')
    .innerJoin('profiles as p', 'p.user_id', 'r.user_id')
    .select(['r.user_id', 'r.mu', 'r.sigma', 'r.matches', 'p.display_name', 'p.avatar'])
    .where('r.rule_set', '=', rules)
    .where('r.matches', '>=', LEADERBOARD_MIN_MATCHES)
    .orderBy(sql`r.mu - 3 * r.sigma`, 'desc')
    .orderBy('r.matches', 'desc')
    .orderBy('r.user_id')
    .limit(Math.min(Math.max(limit, 1), 100))
    .execute()
  return rows.map((r, i) => ({ rank: i + 1, userId: r.user_id, name: r.display_name, avatar: r.avatar, rating: displayRating(r), matches: r.matches }))
}
