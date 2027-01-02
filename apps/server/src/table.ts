import { randomUUID } from 'node:crypto'
import { chooseAction, LEGACY_LEVELS, legacyLevel, normalizeLevels, timeoutAction } from '@mahjong/bots'
import {
  applyAction,
  completedMatch,
  HANDS_PER_MATCH,
  isMatchOver,
  isRuleSet,
  legalActions,
  normalizeHouseRules,
  matchPoints,
  newMatch,
  nextHand,
  playerAt,
  sameAction,
  seatOf,
  settledScores,
  standardHouse,
  viewFor,
  withHouse,
  type Action,
  type Match,
  type Player,
  type Seat,
} from '@mahjong/engine'
import {
  handSummaries,
  MAX_NAME_LENGTH,
  MAX_VOICE_BYTES,
  MAX_VOICE_MS,
  ONLINE_CLAIM_SECONDS,
  REACTION_BURST,
  REACTION_WINDOW_MS,
  REACTIONS,
  type MatchInfo,
  type PlayerSlot,
  type Reaction,
  type ReactionId,
  type Snapshot,
  type TableSettings,
  type VoiceClip,
  type VoiceMemo,
} from '@mahjong/protocol'
import type { OnlineMatchRecord } from './db/matches'

const PLAYERS: Player[] = [0, 1, 2, 3]
const SEATS: Seat[] = [0, 1, 2, 3]

/** Same pacing as solo play, so bots feel like they are thinking. */
export const BOT_DELAY_MS = 450
export const QUICK_DELAY_MS = 120
/** A beat after a call, standing in for the spoken callout clients wait for offline. */
export const CALL_PAUSE_MS = 700
/** A human who sits on their turn this long gets a bot move made for them. */
export const TURN_MS = 60_000
/** A dropped player's seat is kept for them this long; after that anyone joining may take it over. */
export const RESERVE_MS = 2 * 60_000

/** After a restart, a restored match waits this long at most for the players who were at it to come back. */
export const RESTORE_GRACE_MS = 20_000
/** Bump whenever `SavedTable` or the engine's `Match` changes shape: older saves are then dropped, not restored. */
export const SAVED_TABLE_VERSION = 1

/** A player's voice memos must be at least this far apart... */
export const VOICE_GAP_MS = 1000
/** ...and no more than this many in any minute. */
export const VOICE_PER_MINUTE = 20

/** Actions a player calls out loud. */
const CALLS = new Set<Action['type']>(['chow', 'pung', 'kong', 'win'])

/** What the table needs from its host process: timers, the clock and randomness. */
export type TableEnv = {
  setTimeout(fn: () => void, ms: number): { clear(): void }
  now(): number
  /** Uniform 32-bit unsigned integer. */
  random32(): number
  /** Unguessable token for a seat. */
  newToken(): string
  /** Called once when a match's last hand has been scored, with everything needed to record it. */
  onMatchEnd?(record: OnlineMatchRecord): void
}

type Slot = {
  /** Null = no human has this seat (a bot plays it). */
  token: string | null
  name: string
  /** Avatar seed the player picked, if any. */
  avatar: number | null
  /** The connection currently holding this seat, if any. */
  client: string | null
  /** When the holder's connection dropped; their seat stays theirs for `RESERVE_MS`. */
  droppedAt: number | null
  /** Token of whoever left this seat last, so they get it back if it is still free. */
  formerToken: string | null
  /** Verified account of a signed-in player; null = guest. */
  userId: string | null
}

const emptySlot = (formerToken: string | null = null): Slot => ({ token: null, name: '', avatar: null, client: null, droppedAt: null, formerToken, userId: null })

type Timer = { clear(): void } | null

/**
 * Everything a table needs to carry on after a server restart, as JSON. Connections, timers and
 * rate limits are left out; a claim countdown keeps the time it had left.
 */
export type SavedTable = {
  version: number
  phase: 'lobby' | 'playing'
  settings: TableSettings
  slots: (Omit<Slot, 'client' | 'droppedAt'> & { connected: boolean })[]
  host: Player
  match: Match | null
  avatarSeed: number
  step: number
  lastAction: Action | null
  ready: Player[]
  pausedBy: Player | null
  claim: { key: string; leftMs: number } | null
  banned: { tokens: string[]; userIds: string[] }
  handLog: Action[]
  handLogs: Action[][]
  matchId: string
  matchStartedAt: number
  startOccupants: ({ token: string; userId: string | null } | null)[]
  occupantChanged: boolean[]
  matchReported: boolean
}

/** Tidies a player's chosen name: printable, trimmed, bounded. */
export function cleanName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const name = raw.replace(/[\p{C}]/gu, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH)
  return name || fallback
}

/** An avatar seed must be a 32-bit unsigned integer; anything else keeps the fallback. */
export function cleanAvatar(raw: unknown, fallback: number | null): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < 2 ** 32 ? raw : fallback
}

/**
 * One online table: a lobby that turns into a 16-hand match. Holds the only full copy of the game;
 * players receive their own `viewFor` through `snapshotFor`. Transport-free so it can be tested
 * without sockets: `onChange` fires whenever any player's snapshot may differ.
 */
export class Table {
  readonly code: string
  phase: 'lobby' | 'playing' = 'lobby'
  settings: TableSettings = { rules: 'mcr', house: standardHouse('mcr'), botLevels: PLAYERS.map(() => LEGACY_LEVELS.medium), claimSeconds: 40, voiceChat: true, reactions: true }
  private slots: Slot[] = PLAYERS.map(() => emptySlot())
  private host: Player = 0
  private match: Match | null = null
  private avatarSeed = 0
  private step = 0
  /** The action applied last, so a call gets its pause. */
  private lastAction: Action | null = null
  private ready = new Set<Player>()
  private botTimer: Timer = null
  private turnTimer: Timer = null
  /** The claim window the timer belongs to, so bot replies inside it don't restart the clock. */
  private claimKey: string | null = null
  private claimDeadline: number | null = null
  private claimTimer: Timer = null
  /** Who paused play, if it is paused. */
  private pausedBy: Player | null = null
  /** Claim time left when play was paused; the countdown resumes from here. */
  private claimLeft: number | null = null
  /** When each player's recent reactions were sent, for rate limiting. */
  private reactionLog: number[][] = PLAYERS.map(() => [])
  /** When each player's recent voice memos were sent, for rate limiting. */
  private voiceLog: number[][] = PLAYERS.map(() => [])
  /** Seat tokens and accounts the host removed; they can't take a seat here again. */
  private banned = { tokens: new Set<string>(), userIds: new Set<string>() }
  /** Every action applied in the hand in play, in order: with the hand's seed, a replay of it (for bug reports). */
  private handLog: Action[] = []
  /** Actions of the match's earlier hands (the current one is `handLog`). */
  private handLogs: Action[][] = []
  private matchId = ''
  private matchStartedAt = 0
  /** Who sat in each seat when the match began; `null` = a bot. */
  private startOccupants: ({ token: string; userId: string | null } | null)[] = []
  /** Seats whose occupant (or account) changed since the match began. */
  private occupantChanged: boolean[] = []
  /** `onMatchEnd` already called for this match. */
  private matchReported = false
  /** Restored after a restart: players who were here then, whom play waits for (see `RESTORE_GRACE_MS`). */
  private awaiting = new Set<Player>()
  private graceTimer: Timer = null

  constructor(
    code: string,
    private env: TableEnv,
    private onChange: () => void,
  ) {
    this.code = code
  }

  // ---------------------------------------------------------------------------
  // Seats

  /** Players with a human in their seat, connected or not. */
  private humans(): Player[] {
    return PLAYERS.filter((p) => this.slots[p]!.token !== null)
  }

  private connected(p: Player): boolean {
    return this.slots[p]!.client !== null
  }

  playerOf(client: string): Player | null {
    const p = PLAYERS.find((x) => this.slots[x]!.client === client)
    return p ?? null
  }

  /**
   * The seat a join would get: your own (by token), else the one you last left if it is still
   * free, else any seat a bot is playing, else one whose player dropped more than `RESERVE_MS` ago.
   */
  private seatFor(token: string | null): Player | null {
    const slots = this.slots
    if (token) {
      const own = PLAYERS.find((p) => slots[p]!.token === token) ?? PLAYERS.find((p) => slots[p]!.token === null && slots[p]!.formerToken === token)
      if (own !== undefined) return own
    }
    const free = PLAYERS.find((p) => slots[p]!.token === null)
    if (free !== undefined) return free
    const now = this.env.now()
    const lapsed = PLAYERS.find((p) => slots[p]!.client === null && slots[p]!.droppedAt !== null && now - slots[p]!.droppedAt! >= RESERVE_MS)
    return lapsed ?? null
  }

  /** Whether a join with this token would get a seat. Anyone may hop in while a bot holds one. */
  canJoin(token: string | undefined): boolean {
    if (this.isBanned(token ?? null, null)) return false
    return this.seatFor(token ?? null) !== null
  }

  /** Whether the host removed this seat token or account from the table. */
  isBanned(token: string | null | undefined, userId: string | null): boolean {
    return (!!token && this.banned.tokens.has(token)) || (!!userId && this.banned.userIds.has(userId))
  }

  /**
   * Host: remove the human in seat `target` for good. In a match a bot plays on with their score,
   * and anyone new may take the seat; they themselves can't come back. Returns the connection to
   * close, if they were connected; null when refused or nobody was connected.
   */
  kick(client: string, target: unknown): { client: string | null } | null {
    const host = this.playerOf(client)
    if (host === null || host !== this.host || typeof target !== 'number' || !PLAYERS.includes(target as Player) || target === host) return null
    const p = target as Player
    const slot = this.slots[p]!
    if (slot.token === null) return null
    this.banned.tokens.add(slot.token)
    if (slot.userId) this.banned.userIds.add(slot.userId)
    const kicked = slot.client
    // No former token either: the seat is not theirs to reclaim.
    this.slots[p] = emptySlot()
    this.seatChanged(p)
    this.ready.delete(p)
    this.changed()
    return { client: kicked }
  }

  /** How many seats someone new could take right now: bot seats and lapsed reservations. */
  openSeats(): number {
    const now = this.env.now()
    return PLAYERS.filter((p) => {
      const s = this.slots[p]!
      return s.token === null || (s.client === null && s.droppedAt !== null && now - s.droppedAt >= RESERVE_MS)
    }).length
  }

  /** Accounts of the signed-in players holding a seat, including ones whose connection dropped. */
  seatedUserIds(): string[] {
    return PLAYERS.flatMap((p) => {
      const s = this.slots[p]!
      return s.token !== null && s.userId ? [s.userId] : []
    })
  }

  /**
   * Seat a connection, taking over from a bot mid-match if need be. Null if every seat is taken.
   * `userId` must come from a verified access token, never from the client's options.
   */
  join(client: string, options: { name?: unknown; avatar?: unknown; token?: unknown }, userId: string | null = null): Player | null {
    const token = typeof options.token === 'string' ? options.token : null
    if (this.isBanned(token, userId)) return null
    const p = this.seatFor(token)
    if (p === null) return null
    const slot = this.slots[p]!
    if (slot.token === null || slot.token !== token) {
      // A new occupant: keep a returning player's token, otherwise issue one.
      const returning = token !== null && slot.formerToken === token
      this.slots[p] = { ...emptySlot(), token: returning ? token : this.env.newToken() }
      this.seatChanged(p)
    }
    const seated = this.slots[p]!
    if (seated.userId !== userId) this.seatChanged(p)
    seated.client = client
    seated.droppedAt = null
    seated.name = cleanName(options.name, seated.name || `Player ${p + 1}`)
    seated.avatar = cleanAvatar(options.avatar, seated.avatar)
    seated.userId = userId
    // A host expected back after a restart stays host.
    if ((!this.connected(this.host) && !this.awaiting.has(this.host)) || this.slots[this.host]!.token === null) this.host = p
    this.awaiting.delete(p)
    this.changed()
    return p
  }

  /** The connection dropped without saying goodbye: the seat stays theirs for a while, a bot covers it. */
  drop(client: string): void {
    this.vacate(client, false)
  }

  /** The player chose to leave. In a match a bot takes the seat over, and anyone may hop into it. */
  leave(client: string): void {
    this.vacate(client, true)
  }

  private vacate(client: string, forGood: boolean): void {
    const p = this.playerOf(client)
    if (p === null) return
    const slot = this.slots[p]!
    if (this.phase === 'lobby') this.slots[p] = emptySlot()
    else if (forGood) {
      this.slots[p] = emptySlot(slot.token)
      this.seatChanged(p)
    }
    else {
      slot.client = null
      slot.droppedAt = this.env.now()
    }
    this.ready.delete(p)
    if (p === this.host) {
      const next = PLAYERS.find((x) => this.connected(x))
      if (next !== undefined) this.host = next
    }
    this.changed()
  }

  hasConnectedHumans(): boolean {
    return PLAYERS.some((p) => this.connected(p))
  }

  /** Change a player's name and/or avatar. */
  profile(client: string, update: unknown): void {
    const p = this.playerOf(client)
    if (p === null || typeof update !== 'object' || !update) return
    const u = update as { name?: unknown; avatar?: unknown }
    const slot = this.slots[p]!
    slot.name = cleanName(u.name, slot.name)
    slot.avatar = cleanAvatar(u.avatar, slot.avatar)
    this.changed()
  }

  /** A seated player signed in or out; `userId` is verified by the caller. */
  identify(client: string, userId: string | null): void {
    const p = this.playerOf(client)
    if (p === null || this.slots[p]!.userId === userId) return
    this.slots[p]!.userId = userId
    this.seatChanged(p)
    this.changed()
  }

  // ---------------------------------------------------------------------------
  // Lobby

  /**
   * Host: change the table's settings. Voice memos, reactions, bot levels and house rules can
   * change mid-match (levels from the bots' next move, house rules from the next hand); the rest
   * only in the lobby.
   */
  configure(client: string, update: unknown): void {
    if (this.playerOf(client) !== this.host || typeof update !== 'object' || !update) return
    const u = update as Partial<Record<keyof TableSettings | 'difficulty', unknown>>
    if (typeof u.voiceChat === 'boolean') this.settings.voiceChat = u.voiceChat
    if (typeof u.reactions === 'boolean') this.settings.reactions = u.reactions
    if (u.botLevels !== undefined) this.settings.botLevels = normalizeLevels(u.botLevels, this.settings.botLevels)
    if (this.phase === 'lobby') {
      // Another rule set starts from its standard house rules unless new ones come along.
      if (isRuleSet(u.rules) && u.rules !== this.settings.rules) {
        this.settings.rules = u.rules
        this.settings.house = standardHouse(u.rules)
      }
      // A host whose app is from before levels picks one named difficulty for every bot.
      const named = legacyLevel(u.difficulty)
      if (named !== null) this.settings.botLevels = PLAYERS.map(() => named)
      if (ONLINE_CLAIM_SECONDS.includes(u.claimSeconds as never)) this.settings.claimSeconds = u.claimSeconds as TableSettings['claimSeconds']
    }
    if (u.house !== undefined) {
      this.settings.house = normalizeHouseRules(this.settings.rules, u.house)
      // The hand in play keeps its rules; the next one is dealt with these.
      if (this.match) this.match = withHouse(this.match, this.settings.house)
    }
    this.changed()
  }

  start(client: string): void {
    if (this.phase !== 'lobby' || this.playerOf(client) !== this.host) return
    this.avatarSeed = this.env.random32()
    this.newMatch()
  }

  private newMatch(scores?: readonly number[]): void {
    this.stopTimers()
    this.phase = 'playing'
    this.match = newMatch(this.env.random32(), { rules: this.settings.rules, house: this.settings.house }, scores)
    this.handLog = []
    this.handLogs = []
    this.matchId = randomUUID()
    this.matchStartedAt = this.env.now()
    this.startOccupants = this.slots.map((s) => (s.token === null ? null : { token: s.token, userId: s.userId }))
    this.occupantChanged = PLAYERS.map(() => false)
    this.matchReported = false
    // Steps only ever grow, so a click from the previous match can never match the new one.
    this.step++
    this.lastAction = null
    this.pausedBy = null
    this.ready.clear()
    this.changed()
  }

  /** Host, once the last hand is scored: another match with the same people and settings, scores carried over or reset. */
  rematch(client: string, keepScores = false): void {
    if (this.phase !== 'playing' || this.playerOf(client) !== this.host || !this.finished()) return
    this.newMatch(keepScores ? settledScores(this.match!) : undefined)
  }

  /** Host, once the match is over: everyone still here goes back to the lobby. */
  restart(client: string): void {
    if (this.phase !== 'playing' || this.playerOf(client) !== this.host || !this.finished()) return
    this.stopTimers()
    this.phase = 'lobby'
    this.match = null
    this.pausedBy = null
    for (const p of PLAYERS) if (!this.connected(p)) this.slots[p] = emptySlot()
    this.changed()
  }

  /** Mid-match, a seat changed hands (or accounts): whoever sits there now didn't play all of it. */
  private seatChanged(p: Player): void {
    if (this.phase === 'playing') this.occupantChanged[p] = true
  }

  /** The same signed-in player has held seat `p` since the match began (short drops allowed). */
  private playedFullMatch(p: Player): boolean {
    const start = this.startOccupants[p]
    const slot = this.slots[p]!
    return !!start?.userId && !this.occupantChanged[p] && slot.token === start.token && slot.userId === start.userId
  }

  /** The last hand was just scored: hand the finished match to whoever records it, once. */
  private reportIfFinished(): void {
    const m = this.match
    if (this.matchReported || !m || !this.finished()) return
    const done = completedMatch(m)
    if (!done) return
    this.matchReported = true
    this.env.onMatchEnd?.({
      id: this.matchId,
      rules: done.rules,
      house: done.history[0]?.house ?? normalizeHouseRules(done.rules, done.house),
      seed: done.seed,
      startedAt: new Date(this.matchStartedAt),
      endedAt: new Date(this.env.now()),
      hands: handSummaries(done),
      actions: [...this.handLogs, this.handLog],
      scores: matchPoints(done),
      players: PLAYERS.map((p) => {
        const slot = this.slots[p]!
        const human = slot.token !== null
        return { userId: human ? slot.userId : null, name: human ? slot.name : '', avatar: human ? slot.avatar : null, bot: !human, level: human ? null : this.settings.botLevels[p]!, fullMatch: this.playedFullMatch(p) }
      }),
    })
  }

  /** The match is over, or its last hand has been scored. */
  private finished(): boolean {
    const m = this.match
    if (!m) return false
    return isMatchOver(m) || (m.handIndex === HANDS_PER_MATCH - 1 && m.current?.phase.kind === 'ended')
  }

  // ---------------------------------------------------------------------------
  // Play

  /** Anyone at the table may pause (a toilet break) and anyone may resume. */
  pause(client: string): void {
    const p = this.playerOf(client)
    if (p === null || this.phase !== 'playing' || !this.match?.current || this.pausedBy !== null) return
    this.pausedBy = p
    this.changed()
  }

  resume(client: string): void {
    if (this.playerOf(client) === null || this.pausedBy === null) return
    this.pausedBy = null
    this.changed()
  }

  /** A player's move. Ignored unless it quotes the current step and is legal for their own seat. */
  act(client: string, message: unknown): void {
    const p = this.playerOf(client)
    const s = this.match?.current
    if (p === null || !s || typeof message !== 'object' || !message) return
    if (this.pausedBy !== null) return this.onChange() // nobody moves while paused
    const { step, action } = message as { step?: unknown; action?: unknown }
    if (step !== this.step) return this.onChange() // stale: resend so the client catches up
    const legal = legalActions(s, seatOf(this.match!, p))
    // Apply our own copy of the matching legal action, never the client's object.
    const chosen = legal.find((a) => {
      try {
        return sameAction(a, action as Action)
      } catch {
        return false
      }
    })
    if (!chosen) return this.onChange()
    this.commit(chosen)
  }

  /** Between hands: a player says they are ready for the next one. */
  readyUp(client: string): void {
    this.setReady(client, true)
  }

  /** Between hands: a player takes back their ready. */
  unready(client: string): void {
    this.setReady(client, false)
  }

  private setReady(client: string, ready: boolean): void {
    const p = this.playerOf(client)
    if (p === null || !this.betweenHands()) return
    if (ready) this.ready.add(p)
    else this.ready.delete(p)
    this.changed()
  }

  /** Host, once every human at the table is ready: deal the next hand. Nothing deals it otherwise. */
  deal(client: string): void {
    if (this.playerOf(client) !== this.host || !this.betweenHands() || this.pausedBy !== null || !this.allReady()) return
    this.dealNext()
  }

  /** A hand has been scored and another is still to come. */
  private betweenHands(): boolean {
    return this.phase === 'playing' && this.match?.current?.phase.kind === 'ended' && !this.finished()
  }

  /** Every human at the table is ready; seats of those who dropped are bots' and aren't waited for. */
  private allReady(): boolean {
    return this.humans().every((p) => !this.connected(p) || this.ready.has(p))
  }

  private commit(action: Action): void {
    const m = this.match!
    this.match = { ...m, current: applyAction(m.current!, action) }
    this.handLog.push(action)
    this.lastAction = action
    this.step++
    this.changed()
  }

  private stopTimers(): void {
    for (const t of [this.botTimer, this.turnTimer, this.claimTimer]) t?.clear()
    this.botTimer = this.turnTimer = this.claimTimer = null
    this.claimKey = this.claimDeadline = this.claimLeft = null
  }

  /** Something changed: work out what happens next, then tell everyone. */
  private changed(): void {
    this.reportIfFinished()
    this.schedule()
    this.onChange()
  }

  /** The turn loop: `useMatch.pump()` from the solo game, driven by timers instead of a loop. */
  private schedule(): void {
    this.botTimer?.clear()
    this.botTimer = null
    this.turnTimer?.clear()
    this.turnTimer = null
    const m = this.match
    const s = m?.current
    // Nobody watching: hold everything until someone returns.
    if (this.phase !== 'playing' || !m || !s || !this.hasConnectedHumans()) {
      this.stopTimers()
      return
    }
    // Paused, or just restored and still waiting for its players: every clock stops.
    if (this.pausedBy !== null || this.holding()) return this.freeze()
    this.thaw()

    if (s.phase.kind === 'ended') {
      this.claimTimer?.clear()
      this.claimKey = this.claimDeadline = this.claimTimer = null
      // The summary stays up until the host deals the next hand (see `deal`) or, after the last, picks what's next.
      return
    }

    const step = this.step
    // Humans at the table: draws happen for them, claims run on the timer, turns on a longer one.
    for (const seat of SEATS) {
      const p = playerAt(m, seat)
      if (!this.connected(p)) continue
      const legal = legalActions(s, seat)
      if (legal.length === 1 && legal[0]!.type === 'draw') {
        this.botTimer = this.env.setTimeout(() => this.stepIs(step) && this.commit(legal[0]!), QUICK_DELAY_MS)
        this.updateClaimTimer()
        return
      }
    }
    this.updateClaimTimer()

    const botSeat = SEATS.find((seat) => !this.connected(playerAt(m, seat)) && legalActions(s, seat).length > 0)
    if (botSeat !== undefined) {
      const legal = legalActions(s, botSeat)
      const quick = legal.every((a) => a.type === 'draw' || a.type === 'pass' || a.type === 'win')
      const called = this.lastAction !== null && CALLS.has(this.lastAction.type)
      const delay = (quick ? QUICK_DELAY_MS : BOT_DELAY_MS) + (called ? CALL_PAUSE_MS : 0)
      this.botTimer = this.env.setTimeout(() => {
        if (!this.stepIs(step)) return
        this.commit(this.botMove(botSeat))
      }, delay)
      return
    }

    // Only connected humans can act. Outside claim windows, don't let one idle player stall the table.
    const turnSeat = SEATS.find((seat) => legalActions(s, seat).length > 0)
    if (turnSeat !== undefined && s.phase.kind !== 'claim' && s.phase.kind !== 'robKong') {
      this.turnTimer = this.env.setTimeout(() => {
        if (this.stepIs(step)) this.commit(this.botMove(turnSeat))
      }, TURN_MS)
    }
  }

  /** Paused: stop every clock, remembering how long the current claim still had. */
  private freeze(): void {
    if (this.claimTimer && this.claimDeadline !== null) {
      this.claimLeft = Math.max(0, this.claimDeadline - this.env.now())
      this.claimTimer.clear()
      this.claimTimer = null
      this.claimDeadline = null
    }
  }

  /** Resumed: the claim countdown picks up where it stopped. */
  private thaw(): void {
    if (this.claimLeft === null) return
    const key = this.claimKey
    const left = this.claimLeft
    this.claimLeft = null
    if (key === null) return
    this.claimDeadline = this.env.now() + left
    this.claimTimer = this.env.setTimeout(() => this.claimExpired(key), left)
  }

  /** Still waiting for players who were here before a restart; a seat that emptied meanwhile isn't waited for. */
  private holding(): boolean {
    for (const p of this.awaiting) if (this.slots[p]!.token === null || this.connected(p)) this.awaiting.delete(p)
    if (this.awaiting.size === 0) {
      this.graceTimer?.clear()
      this.graceTimer = null
    }
    return this.awaiting.size > 0
  }

  private stepIs(step: number): boolean {
    return this.step === step && this.phase === 'playing' && this.pausedBy === null
  }

  /** Every decision rolls its own fresh seed: never derived from the wall's seed, nor shared between bots. */
  private botMove(seat: Seat): Action {
    const s = this.match!.current!
    return chooseAction({
      view: viewFor(s, seat),
      legal: legalActions(s, seat),
      level: this.settings.botLevels[playerAt(this.match!, seat)]!,
      seed: this.env.random32(),
    })
  }

  /** Starts, keeps or stops the claim countdown for humans who may still answer. */
  private updateClaimTimer(): void {
    const m = this.match!
    const s = m.current!
    const phase = s.phase
    const answering =
      phase.kind === 'claim' || phase.kind === 'robKong'
        ? SEATS.filter((seat) => this.connected(playerAt(m, seat)) && timeoutAction(legalActions(s, seat)))
        : []
    if (answering.length === 0 || (phase.kind !== 'claim' && phase.kind !== 'robKong')) {
      this.claimTimer?.clear()
      this.claimKey = this.claimDeadline = this.claimTimer = null
      return
    }
    const key = `${m.handIndex}:${phase.kind}:${phase.tile.id}`
    if (key === this.claimKey) return
    this.claimTimer?.clear()
    this.claimKey = key
    const ms = this.settings.claimSeconds * 1000
    this.claimDeadline = this.env.now() + ms
    this.claimTimer = this.env.setTimeout(() => this.claimExpired(key), ms)
  }

  /** Time's up: everyone still able to pass does (V31: only ever `pass`, and only when legal). */
  private claimExpired(key: string): void {
    this.claimTimer = null
    if (key !== this.claimKey) return
    const m = this.match
    const s = m?.current
    if (!m || !s) return
    for (const seat of SEATS) {
      const now = this.match!.current!
      const pass = timeoutAction(legalActions(now, seat))
      if (pass && this.connected(playerAt(m, seat))) {
        this.match = { ...this.match!, current: applyAction(now, pass) }
        this.handLog.push(pass)
        this.step++
      }
    }
    this.changed()
  }

  private dealNext(): void {
    const m = this.match!
    const s = m.current!
    if (s.phase.kind !== 'ended') return
    this.match = nextHand(m, s.phase.result)
    this.handLogs.push(this.handLog)
    this.handLog = []
    this.lastAction = null
    this.step++
    this.ready.clear()
    this.claimKey = this.claimDeadline = null
    this.changed()
  }

  // ---------------------------------------------------------------------------
  // Reactions

  /**
   * A player's emoji reaction, checked and stamped with who sent it, for the room to pass on to
   * everyone else; null if it should be dropped (not seated, reactions off, unknown emoji, or too frequent).
   */
  react(client: string, message: unknown): Reaction | null {
    const from = this.playerOf(client)
    if (from === null || !this.settings.reactions || !message || typeof message !== 'object') return null
    const { reaction } = message as { reaction?: unknown }
    if (!REACTIONS.includes(reaction as ReactionId)) return null
    const now = this.env.now()
    const recent = this.reactionLog[from]!.filter((t) => t > now - REACTION_WINDOW_MS)
    if (recent.length >= REACTION_BURST) return null
    recent.push(now)
    this.reactionLog[from] = recent
    return { from, reaction: reaction as ReactionId }
  }

  // ---------------------------------------------------------------------------
  // Voice

  /**
   * A player's voice memo, checked and stamped with who sent it, for the room to pass on to
   * everyone else; null if it should be dropped (not seated, voice off, malformed, too big, or too frequent).
   */
  voice(client: string, message: unknown): VoiceMemo | null {
    const from = this.playerOf(client)
    if (from === null || !this.settings.voiceChat || !message || typeof message !== 'object') return null
    const { mime, ms, data } = message as Partial<Record<keyof VoiceClip, unknown>>
    if (!(data instanceof Uint8Array) || data.byteLength === 0 || data.byteLength > MAX_VOICE_BYTES) return null
    if (typeof mime !== 'string' || mime.length > 64 || !/^audio\/[\w.+-]+(;[\w=.,+\- ]*)?$/.test(mime)) return null
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null
    const now = this.env.now()
    const recent = this.voiceLog[from]!.filter((t) => t > now - 60_000)
    if (recent.length >= VOICE_PER_MINUTE || (recent.length > 0 && now - recent[recent.length - 1]! < VOICE_GAP_MS)) return null
    recent.push(now)
    this.voiceLog[from] = recent
    return { from, mime, ms: Math.min(ms, MAX_VOICE_MS), data: new Uint8Array(data) }
  }

  // ---------------------------------------------------------------------------
  // What each player sees

  snapshotFor(client: string): Snapshot | null {
    const you = this.playerOf(client)
    if (you === null) return null
    return {
      code: this.code,
      phase: this.phase,
      you,
      token: this.slots[you]!.token!,
      host: this.host,
      players: PLAYERS.map((p): PlayerSlot => {
        const slot = this.slots[p]!
        const human = slot.token !== null
        return { name: human ? slot.name : null, avatar: human ? slot.avatar : null, connected: slot.client !== null, userId: human ? slot.userId : null }
      }),
      settings: { ...this.settings },
      match: this.matchInfo(you),
    }
  }

  private matchInfo(you: Player): MatchInfo | null {
    const m = this.match
    if (!m || this.phase !== 'playing') return null
    const s = m.current
    const seat = seatOf(m, you)
    const legal = s ? legalActions(s, seat) : []
    const claimMs = this.claimLeft ?? (this.claimDeadline === null ? null : Math.max(0, this.claimDeadline - this.env.now()))
    const claiming = claimMs !== null && legal.some((a) => a.type === 'pass')
    return {
      avatarSeed: this.avatarSeed,
      handIndex: m.handIndex,
      scores: [...m.scores],
      seatPlayers: SEATS.map((x) => playerAt(m, x)),
      over: isMatchOver(m),
      step: this.step,
      view: s ? viewFor(s, seat) : null,
      legal,
      claimMs: claiming ? claimMs : null,
      ready: PLAYERS.map((p) => this.ready.has(p)),
      allReady: this.betweenHands() && this.allReady(),
      final: this.finished(),
      paused: this.pausedBy,
      returning: this.awaiting.size > 0 ? [...this.awaiting].sort() : null,
    }
  }

  /**
   * The whole table as the server sees it, for bug reports: every hand, the wall and this hand's
   * actions. Seat tokens are left out; this never goes to players.
   */
  diagnostics() {
    return {
      code: this.code,
      phase: this.phase,
      settings: this.settings,
      host: this.host,
      players: this.slots.map((slot) => ({ human: slot.token !== null, name: slot.name, avatar: slot.avatar, connected: slot.client !== null, droppedAt: slot.droppedAt, signedIn: slot.userId !== null })),
      step: this.step,
      pausedBy: this.pausedBy,
      ready: [...this.ready],
      match: this.match,
      handLog: this.handLog,
    }
  }

  // ---------------------------------------------------------------------------
  // Restarts

  /** The table as JSON, to survive a server restart (see `Table.restore`). Holds seat tokens: server-side only. */
  save(): SavedTable {
    const claimLeft = this.claimLeft ?? (this.claimDeadline === null ? null : Math.max(0, this.claimDeadline - this.env.now()))
    return {
      version: SAVED_TABLE_VERSION,
      phase: this.phase,
      settings: this.settings,
      slots: this.slots.map(({ client, droppedAt: _, ...slot }) => ({ ...slot, connected: client !== null })),
      host: this.host,
      match: this.match,
      avatarSeed: this.avatarSeed,
      step: this.step,
      lastAction: this.lastAction,
      ready: [...this.ready],
      pausedBy: this.pausedBy,
      claim: this.claimKey !== null && claimLeft !== null ? { key: this.claimKey, leftMs: claimLeft } : null,
      banned: { tokens: [...this.banned.tokens], userIds: [...this.banned.userIds] },
      handLog: this.handLog,
      handLogs: this.handLogs,
      matchId: this.matchId,
      matchStartedAt: this.matchStartedAt,
      startOccupants: this.startOccupants,
      occupantChanged: this.occupantChanged,
      matchReported: this.matchReported,
    }
  }

  /**
   * A table saved by `save`, possibly by another server process, as it was: same seats, tokens,
   * match and step. Nobody is connected yet; each player's seat is reserved for them from now on
   * (V44), and a match under way holds still until those who were at it return or
   * `RESTORE_GRACE_MS` passes; the host stays host if they return within it. Null if the save is
   * from an incompatible version.
   */
  static restore(code: string, env: TableEnv, onChange: () => void, saved: unknown): Table | null {
    const s = saved as Partial<SavedTable> | null
    if (!s || typeof s !== 'object' || s.version !== SAVED_TABLE_VERSION) return null
    try {
      return Table.fromSave(code, env, onChange, s as SavedTable)
    } catch {
      return null
    }
  }

  private static fromSave(code: string, env: TableEnv, onChange: () => void, s: SavedTable): Table {
    const t = new Table(code, env, onChange)
    const now = env.now()
    t.phase = s.phase
    // Tables saved before bots had levels carry one named difficulty for them all.
    const { difficulty, ...settings } = s.settings as TableSettings & { difficulty?: unknown }
    t.settings = { ...settings, botLevels: normalizeLevels(settings.botLevels, PLAYERS.map(() => legacyLevel(difficulty) ?? LEGACY_LEVELS.medium)) }
    t.slots = s.slots.map(({ connected: _, ...slot }) => ({ ...slot, client: null, droppedAt: slot.token === null ? null : now }))
    t.host = s.host
    t.match = s.match
    t.avatarSeed = s.avatarSeed
    t.step = s.step
    t.lastAction = s.lastAction
    t.ready = new Set(s.ready)
    t.pausedBy = s.pausedBy
    if (s.claim) {
      // `thaw` resumes the countdown from here once play runs again.
      t.claimKey = s.claim.key
      t.claimLeft = s.claim.leftMs
    }
    t.banned = { tokens: new Set(s.banned.tokens), userIds: new Set(s.banned.userIds) }
    t.handLog = s.handLog
    t.handLogs = s.handLogs
    t.matchId = s.matchId
    t.matchStartedAt = s.matchStartedAt
    t.startOccupants = s.startOccupants
    t.occupantChanged = s.occupantChanged
    t.matchReported = s.matchReported
    t.awaiting = new Set(PLAYERS.filter((p) => s.slots[p]!.connected && s.slots[p]!.token !== null))
    if (t.awaiting.size > 0)
      t.graceTimer = env.setTimeout(() => {
        t.graceTimer = null
        t.awaiting.clear()
        // The host didn't make it back: hosting passes on, as it does when a host drops.
        const next = PLAYERS.find((p) => t.connected(p))
        if (!t.connected(t.host) && next !== undefined) t.host = next
        t.changed()
      }, RESTORE_GRACE_MS)
    return t
  }

  dispose(): void {
    this.stopTimers()
    this.graceTimer?.clear()
    this.graceTimer = null
  }
}
