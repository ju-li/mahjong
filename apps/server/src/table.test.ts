import { describe, expect, it } from 'vitest'
import { chooseAction, LEGACY_LEVELS } from '@mahjong/bots'
import { seatOf, settledScores, STANDARD_HOUSE, type GameState, type Match, type Player } from '@mahjong/engine'
import { MAX_VOICE_BYTES, MAX_VOICE_MS, REACTION_BURST, REACTION_WINDOW_MS, type Snapshot } from '@mahjong/protocol'
import { cleanAvatar, cleanName, RESERVE_MS, RESTORE_GRACE_MS, SAVED_TABLE_VERSION, Table, TURN_MS, VOICE_GAP_MS, VOICE_PER_MINUTE, type SavedTable, type TableEnv } from './table'

/** Timers that only fire when the test moves the clock. */
class FakeEnv implements TableEnv {
  time = 0
  onMatchEnd?: TableEnv['onMatchEnd']
  private seq = 0
  private timers: { at: number; seq: number; fn: () => void; live: boolean }[] = []
  private counter = 1

  setTimeout(fn: () => void, ms: number) {
    const timer = { at: this.time + ms, seq: this.seq++, fn, live: true }
    this.timers.push(timer)
    return { clear: () => void (timer.live = false) }
  }
  now() {
    return this.time
  }
  random32() {
    return (this.counter++ * 2654435761) >>> 0
  }
  newToken() {
    return `token-${this.counter++}`
  }
  /** Run every timer due within `ms`, in order. */
  advance(ms: number) {
    const end = this.time + ms
    for (;;) {
      this.timers = this.timers.filter((t) => t.live)
      const next = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.seq - b.seq)[0]
      if (!next) break
      this.time = next.at
      next.live = false
      next.fn()
    }
    this.time = end
  }
}

type Internals = { match: Match | null }
const state = (t: Table): GameState | null => (t as unknown as Internals).match?.current ?? null
const matchOf = (t: Table): Match => (t as unknown as Internals).match!

/** A table plus a log of every snapshot each client would have been sent. */
function setup(names: string[]) {
  const env = new FakeEnv()
  const sent: { client: string; snap: Snapshot }[] = []
  let table!: Table
  const clients = names.map((_, i) => `c${i}`)
  table = new Table('ABCD', env, () => {
    for (const c of clients) {
      const snap = table.snapshotFor(c)
      if (snap) sent.push({ client: c, snap: JSON.parse(JSON.stringify(snap)) as Snapshot })
    }
    // V16: nothing another seat holds concealed reaches a client until the hand ends.
    const s = state(table)
    if (!s) return
    for (const c of clients) {
      const p = table.playerOf(c)
      if (p === null) continue
      const json = JSON.stringify(table.snapshotFor(c))
      const mine = seatOf(matchOf(table), p)
      s.hands.forEach((hand, seat) => {
        if (seat === mine || s.phase.kind === 'ended') return
        for (const tile of hand) expect(json).not.toMatch(new RegExp(`"id":${tile.id}[,}]`))
      })
      expect(json).not.toContain(`${matchOf(table).seed}`)
    }
  })
  names.forEach((name, i) => table.join(clients[i]!, { name }))
  const snap = (c: string) => table.snapshotFor(c)!
  return { env, table, clients, sent, snap }
}

/** Every connected client plays like a bot and readies up between hands; the host then deals. */
function autoplay(table: Table, clients: string[], snap: (c: string) => Snapshot) {
  for (const c of clients) {
    const m = snap(c)?.match
    if (!m?.view) continue
    if (m.view.phase.kind === 'ended') {
      if (!m.ready[snap(c).you]) table.readyUp(c)
      else if (snap(c).match!.allReady && snap(c).host === snap(c).you) table.deal(c)
    } else if (m.legal.length > 0) {
      table.act(c, { step: m.step, action: chooseAction({ view: m.view, legal: m.legal, level: 10, seed: m.step }) })
    }
  }
}

/** Everyone plays until the hand in play has been scored. */
function playHand(env: FakeEnv, table: Table, clients: string[], snap: (c: string) => Snapshot) {
  for (let i = 0; i < 100_000 && snap('c0').match!.view?.phase.kind !== 'ended'; i++) {
    autoplay(table, clients, snap)
    if (snap('c0').match!.view?.phase.kind !== 'ended') env.advance(500)
  }
}

describe('cleanName', () => {
  it('trims, strips control characters and bounds the length', () => {
    expect(cleanName('  Ann\u0000ie  ', 'x')).toBe('Annie')
    expect(cleanName('a'.repeat(40), 'x')).toHaveLength(16)
    expect(cleanName('   ', 'Player 2')).toBe('Player 2')
    expect(cleanName(42, 'Player 2')).toBe('Player 2')
  })
})

describe('cleanAvatar', () => {
  it('accepts 32-bit unsigned integers only', () => {
    expect(cleanAvatar(12345, null)).toBe(12345)
    expect(cleanAvatar(2 ** 32, 7)).toBe(7)
    expect(cleanAvatar(-1, 7)).toBe(7)
    expect(cleanAvatar(1.5, null)).toBeNull()
    expect(cleanAvatar('3', null)).toBeNull()
  })
})

describe('lobby', () => {
  it('keeps the name and avatar each player picks', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    table.join('c2', { name: 'Cy', avatar: 99 })
    expect(snap('c0').players.map((p) => p.avatar)).toEqual([null, null, 99, null])
    table.profile('c0', { name: 'Annie', avatar: 42 })
    table.profile('c1', { avatar: 'nope' })
    expect(snap('c1').players.map((p) => p.name)).toEqual(['Annie', 'Bo', 'Cy', null])
    expect(snap('c1').players.map((p) => p.avatar)).toEqual([42, null, 99, null])
  })

  it('seats up to four, makes the first the host and hands hosting on', () => {
    const { table, snap } = setup(['Ann', 'Bo', 'Cy', 'Di'])
    expect(snap('c0').host).toBe(0)
    expect(snap('c2').players.map((p) => p.name)).toEqual(['Ann', 'Bo', 'Cy', 'Di'])
    expect(table.canJoin(undefined)).toBe(false)
    expect(table.join('c4', { name: 'Ed' })).toBeNull()
    table.leave('c0')
    expect(snap('c1').host).toBe(1)
    expect(snap('c1').players[0]!.name).toBeNull() // seat freed in the lobby
    expect(table.canJoin(undefined)).toBe(true)
  })

  it('only the host configures and starts', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    table.configure('c1', { rules: 'hk' })
    table.start('c1')
    expect(snap('c0').settings.rules).toBe('mcr')
    expect(snap('c0').phase).toBe('lobby')
    table.configure('c0', { rules: 'hk', botLevels: [1, 2, 3, 4], claimSeconds: 60 })
    table.configure('c0', { rules: 'riichi', claimSeconds: 10 }) // not offered: ignored
    table.configure('c0', { botLevels: [5, 0, 21, 'x'] }) // only real levels count
    expect(snap('c1').settings.botLevels).toEqual([5, 2, 3, 4])
    table.configure('c0', { difficulty: 'hard' }) // a host's app from before levels
    expect(snap('c1').settings).toEqual({ rules: 'hk', house: STANDARD_HOUSE.hk, botLevels: [20, 20, 20, 20], claimSeconds: 60, voiceChat: true, reactions: true })
    table.start('c0')
    expect(snap('c1').phase).toBe('playing')
  })

  it('takes the host\'s house rules, cleaned, and resets them with another rule set', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    table.configure('c0', { rules: 'hk', house: { kongFaan: 'each1', payment: 'full', maxFaan: 99 } })
    expect(snap('c1').settings.house).toEqual({ ...STANDARD_HOUSE.hk, kongFaan: 'each1', payment: 'full' })
    table.configure('c1', { house: STANDARD_HOUSE.hk }) // not the host
    expect(snap('c1').settings.house).toEqual({ ...STANDARD_HOUSE.hk, kongFaan: 'each1', payment: 'full' })
    table.configure('c0', { rules: 'mcr' })
    expect(snap('c1').settings.house).toEqual(STANDARD_HOUSE.mcr)
    table.configure('c0', { rules: 'hk', house: { minFaan: 1 } })
    table.start('c0')
    expect(snap('c1').match!.view!.house).toEqual({ ...STANDARD_HOUSE.hk, minFaan: 1 })
  })

  it('plays Singapore with its own house rules', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    table.configure('c0', { rules: 'sg', house: { minTai: 3, payment: 'split', curve: 'full' } })
    expect(snap('c1').settings).toMatchObject({ rules: 'sg', house: { ...STANDARD_HOUSE.sg, minTai: 3, payment: 'split' } })
    table.start('c0')
    const view = snap('c1').match!.view!
    expect(view.rules).toBe('sg')
    expect(view.wallCount + view.concealedCounts.reduce((a, b) => a + b, 0) + view.flowers.flat().length).toBe(148)
  })

  it('applies house rules changed mid-match from the next hand', () => {
    const { env, table, clients, snap } = setup(['Ann', 'Bo'])
    table.configure('c0', { rules: 'hk' })
    table.start('c0')
    const changed = { ...STANDARD_HOUSE.hk, kongFaan: 'melded1concealed2' }
    table.configure('c0', { house: changed, rules: 'mcr' }) // rule set: lobby only
    expect(snap('c1').settings).toMatchObject({ rules: 'hk', house: changed })
    expect(snap('c1').match!.view!.house).toEqual(STANDARD_HOUSE.hk)
    playHand(env, table, clients, snap)
    for (let i = 0; i < 100 && snap('c1').match!.handIndex === 0; i++) autoplay(table, clients, snap)
    expect(snap('c1').match!.handIndex).toBe(1)
    expect(snap('c1').match!.view!.house).toEqual(changed)
  })

  it('lets the host switch voice memos and reactions mid-match, but nothing else', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    table.configure('c0', { voiceChat: false })
    expect(snap('c1').settings).toMatchObject({ voiceChat: false, reactions: true })
    table.start('c0')
    table.configure('c1', { reactions: false, botLevels: [1, 1, 1, 1] }) // not the host
    expect(snap('c1').settings.reactions).toBe(true)
    table.configure('c0', { reactions: false, voiceChat: true, botLevels: [19, 19, 19, 6], rules: 'hk', claimSeconds: 120 })
    expect(snap('c1').settings).toEqual({ rules: 'mcr', house: STANDARD_HOUSE.mcr, botLevels: [19, 19, 19, 6], claimSeconds: 40, voiceChat: true, reactions: false })
    table.configure('c0', { voiceChat: 'no' }) // not a switch: ignored
    expect(snap('c1').settings.voiceChat).toBe(true)
  })
})

describe('play', () => {
  it('fills empty seats with bots that play on their own', () => {
    const { env, table, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    expect(snap('c0').players.map((p) => p.name)).toEqual(['Ann', 'Bo', null, null])
    const before = snap('c0').match!.step
    // Advance until a human must choose; bots and auto-draws move things along meanwhile.
    for (let i = 0; i < 200 && snap('c0').match!.legal.length + snap('c1').match!.legal.length === 0; i++) env.advance(1000)
    expect(snap('c0').match!.legal.length + snap('c1').match!.legal.length).toBeGreaterThan(0)
    expect(snap('c0').match!.step).toBeGreaterThanOrEqual(before)
  })

  it('ignores stale and illegal actions', () => {
    const { env, table, snap } = setup(['Ann'])
    table.start('c0')
    for (let i = 0; i < 200 && snap('c0').match!.legal.length === 0; i++) env.advance(1000)
    const m = snap('c0').match!
    const before = state(table)
    table.act('c0', { step: m.step - 1, action: m.legal[0] })
    table.act('c0', { step: m.step, action: { type: 'discard', seat: m.view!.seat, tileId: 999 } })
    table.act('c0', { step: m.step, action: { type: 'chow', seat: m.view!.seat, tileIds: 'nope' } })
    table.act('c0', 'garbage')
    expect(state(table)).toBe(before)
    table.act('c0', { step: m.step, action: m.legal[0] })
    expect(state(table)).not.toBe(before)
  })

  it('passes for a human whose claim timer runs out', () => {
    const { env, table, snap } = setup(['Ann'])
    table.start('c0')
    let claimMs: number | null = null
    for (let i = 0; i < 2000 && claimMs === null; i++) {
      const m = snap('c0').match!
      if (m.claimMs !== null) claimMs = m.claimMs
      else if (m.legal.length && m.view!.phase.kind === 'discard') table.act('c0', { step: m.step, action: m.legal.find((a) => a.type === 'discard') })
      else env.advance(200)
    }
    // The window may have opened a moment before this snapshot (a bot answered first).
    expect(claimMs).toBeGreaterThan(39_000)
    expect(claimMs).toBeLessThanOrEqual(40_000)
    const step = snap('c0').match!.step
    env.advance(40_000)
    expect(snap('c0').match!.step).toBeGreaterThan(step)
    expect(snap('c0').match!.claimMs).not.toBe(40_000)
  })

  it('makes a move for a human who sits on their turn', () => {
    const { env, table, snap } = setup(['Ann'])
    table.start('c0')
    const myDiscard = () => {
      const v = snap('c0').match!.view!
      return v.phase.kind === 'discard' && v.turn === v.seat
    }
    for (let i = 0; i < 2000 && !myDiscard(); i++) {
      const m = snap('c0').match!
      if (m.claimMs !== null) table.act('c0', { step: m.step, action: m.legal.find((a) => a.type === 'pass') })
      else env.advance(200)
    }
    const step = snap('c0').match!.step
    env.advance(TURN_MS)
    expect(snap('c0').match!.step).toBeGreaterThan(step)
  })

  it('lets a bot cover a dropped player, who can reclaim the seat with their token', () => {
    const { env, table, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    const token = snap('c1').token
    table.drop('c1')
    expect(snap('c0').players[1]).toEqual({ name: 'Bo', avatar: null, connected: false, userId: null })
    // With Bo gone, only Ann ever has to act.
    for (let i = 0; i < 300; i++) {
      autoplay(table, ['c0'], snap)
      env.advance(1000)
    }
    expect(snap('c0').match!.step).toBeGreaterThan(20)
    // Bo's seat stays reserved: a newcomer hops into a bot's seat instead.
    expect(table.join('c8', { name: 'Cy' })).toBe(2)
    expect(table.join('c9', { token })).toBe(1)
    expect(table.snapshotFor('c9')!.players[1]).toEqual({ name: 'Bo', avatar: null, connected: true, userId: null })
  })

  it('pauses while nobody is connected', () => {
    const { env, table, snap } = setup(['Ann'])
    table.start('c0')
    const token = snap('c0').token
    table.drop('c0')
    const before = state(table)
    env.advance(600_000)
    expect(state(table)).toBe(before)
    table.join('c0', { token })
    // Play resumes: bots move, or Ann's own turn times out.
    env.advance(TURN_MS + 5_000)
    expect(state(table)).not.toBe(before)
  })

  it('deals the next hand only when the host says so, once every connected human is ready', () => {
    const { env, table, clients, snap } = setup(['Ann', 'Bo', 'Cy'])
    table.start('c0')
    playHand(env, table, clients, snap)
    const m = () => snap('c0').match!
    expect(m().ready).toEqual([false, false, false, false])
    expect(m().allReady).toBe(false)
    table.readyUp('c0')
    table.readyUp('c1')
    table.deal('c0') // Cy isn't ready
    // However long Cy lingers over the summary, the table waits for them.
    env.advance(3_600_000)
    expect(m().handIndex).toBe(0)
    expect(m().ready).toEqual([true, true, false, false])
    // Bo changes their mind, then everyone is ready.
    table.unready('c1')
    expect(m().ready).toEqual([true, false, false, false])
    table.readyUp('c1')
    table.readyUp('c2')
    expect(m().allReady).toBe(true)
    env.advance(600_000)
    expect(m().handIndex).toBe(0) // still up to the host
    table.deal('c1') // not the host
    expect(m().handIndex).toBe(0)
    table.deal('c0')
    expect(m().handIndex).toBe(1)
    expect(m().view!.phase.kind).not.toBe('ended')
    expect(m().ready).toEqual([false, false, false, false])
    // Ready only means something between hands.
    table.readyUp('c1')
    expect(m().ready[1]).toBe(false)
  })

  it('stops waiting for a human who drops', () => {
    const { env, table, clients, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    playHand(env, table, clients, snap)
    table.readyUp('c0')
    expect(snap('c0').match!.allReady).toBe(false)
    table.drop('c1')
    expect(snap('c0').match!.allReady).toBe(true)
    table.deal('c0')
    expect(snap('c0').match!.handIndex).toBe(1)
  })

  it('keeps the final summary up until the host chooses; keeping going starts a fresh match', () => {
    const { env, table, clients, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    const internals = table as unknown as { match: Match }
    internals.match = { ...internals.match, handIndex: 15 }
    for (let i = 0; i < 100_000 && snap('c0').match!.view?.phase.kind !== 'ended'; i++) {
      autoplay(table, clients, snap)
      if (snap('c0').match!.view?.phase.kind !== 'ended') env.advance(500)
    }
    expect(snap('c0').match!.final).toBe(true)
    // The final summary stays up however long people look at it.
    table.readyUp('c0')
    table.readyUp('c1')
    env.advance(600_000)
    expect(snap('c0').match!.view!.phase.kind).toBe('ended')
    table.restart('c1') // not the host
    table.rematch('c1')
    expect(snap('c0').match!.handIndex).toBe(15)
    table.rematch('c0')
    const again = snap('c1').match!
    expect(again.handIndex).toBe(0)
    expect(again.final).toBe(false)
    expect(again.scores).toEqual([0, 0, 0, 0])
    expect(snap('c1').players.map((p) => p.name)).toEqual(['Ann', 'Bo', null, null])
  })

  it('carries the final totals into the next match when the host keeps going', () => {
    const { env, table, clients, snap } = setup(['Ann', 'Bo'])
    const records: Parameters<NonNullable<TableEnv['onMatchEnd']>>[0][] = []
    env.onMatchEnd = (r) => records.push(r)
    table.start('c0')
    const internals = table as unknown as { match: Match }
    internals.match = { ...internals.match, handIndex: 15, scores: [40, -10, -10, -20] }
    for (let i = 0; i < 100_000 && !snap('c0').match!.final; i++) {
      autoplay(table, clients, snap)
      if (!snap('c0').match!.final) env.advance(500)
    }
    const final = settledScores(internals.match)
    expect(final.reduce((a, b) => a + b, 0)).toBe(0)
    // History and ratings get this match's own points, never the carried-in totals.
    expect(records).toHaveLength(1)
    expect(records[0]!.scores).toEqual(final.map((s, p) => s - [40, -10, -10, -20][p]!))
    table.rematch('c0', true)
    const again = snap('c1').match!
    expect(again.handIndex).toBe(0)
    expect(again.final).toBe(false)
    expect(again.scores).toEqual(final)
  })

  it('takes everyone back to the lobby after the last hand if the host chooses', () => {
    const { env, table, clients, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    const internals = table as unknown as { match: Match }
    internals.match = { ...internals.match, handIndex: 15 }
    for (let i = 0; i < 100_000 && !snap('c0').match!.final; i++) {
      autoplay(table, clients, snap)
      if (!snap('c0').match!.final) env.advance(500)
    }
    table.restart('c1') // not the host
    expect(snap('c0').phase).toBe('playing')
    table.restart('c0')
    expect(snap('c0').phase).toBe('lobby')
  })

  it('plays a whole match to the end and returns to the lobby', () => {
    const { env, table, clients, snap } = setup(['Ann', 'Bo', 'Cy'])
    table.configure('c0', { botLevels: [10, 10, 10, 10] })
    table.start('c0')
    for (let i = 0; i < 100_000 && !snap('c0').match!.final; i++) {
      autoplay(table, clients, snap)
      env.advance(500)
    }
    const m = snap('c0').match!
    expect(m.final).toBe(true)
    expect(m.handIndex).toBe(15)
    expect(m.view!.phase.kind).toBe('ended')
    expect(m.scores.reduce((a, b) => a + b, 0)).toBe(0)
    table.restart('c1') // not the host
    expect(snap('c0').phase).toBe('playing')
    table.restart('c0')
    expect(snap('c0').phase).toBe('lobby')
    expect(snap('c0').players.map((p) => p.name)).toEqual(['Ann', 'Bo', 'Cy', null])
    expect(([0, 1, 2] as Player[]).every((p) => snap(clients[p]!).you === p)).toBe(true)
  })
})

describe('hop in, hop out', () => {
  it('lets friends take over a bot mid-match, keeping its score, until all four seats are people', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    const internals = table as unknown as { match: Match }
    internals.match = { ...internals.match, scores: [10, -4, 7, -13] }
    expect(table.canJoin(undefined)).toBe(true)
    expect(table.join('c2', { name: 'Cy' })).toBe(2)
    expect(table.join('c3', { name: 'Di' })).toBe(3)
    expect(table.canJoin(undefined)).toBe(false)
    expect(table.join('c4', { name: 'Ed' })).toBeNull()
    const cy = table.snapshotFor('c2')!
    expect(cy.you).toBe(2)
    expect(cy.match!.scores[2]).toBe(7)
    expect(cy.match!.view).not.toBeNull()
    expect(snap('c0').players.map((p) => p.name)).toEqual(['Ann', 'Bo', 'Cy', 'Di'])
  })

  it('frees the seat of someone who leaves, and gives it back if they return while it is free', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    const token = snap('c1').token
    table.leave('c1')
    expect(snap('c0').players[1]).toEqual({ name: null, avatar: null, connected: false, userId: null }) // a bot again
    expect(table.join('c5', { name: 'Bo', token })).toBe(1)
    expect(table.snapshotFor('c5')!.token).toBe(token)
    // Once someone else has it, the leaver hops into another free seat.
    table.leave('c5')
    expect(table.join('c6', { name: 'Cy' })).toBe(1)
    expect(table.join('c7', { name: 'Bo', token })).toBe(2)
  })

  it('holds a dropped seat for a while, then lets a newcomer take it', () => {
    const { env, table, snap } = setup(['Ann', 'Bo', 'Cy', 'Di'])
    table.start('c0')
    table.drop('c1')
    expect(table.canJoin(undefined)).toBe(false)
    env.advance(RESERVE_MS)
    expect(table.join('c9', { name: 'Ed' })).toBe(1)
    expect(snap('c0').players[1]).toEqual({ name: 'Ed', avatar: null, connected: true, userId: null })
  })

  it('counts the seats a newcomer could take: bot seats and lapsed reservations', () => {
    const { env, table } = setup(['Ann', 'Bo'])
    expect(table.openSeats()).toBe(2)
    table.start('c0')
    expect(table.openSeats()).toBe(2)
    table.join('c2', { name: 'Cy' })
    table.join('c3', { name: 'Di' })
    expect(table.openSeats()).toBe(0)
    table.drop('c1')
    expect(table.openSeats()).toBe(0)
    env.advance(RESERVE_MS)
    expect(table.openSeats()).toBe(1)
    table.leave('c2')
    expect(table.openSeats()).toBe(2)
  })
})

describe('removing players', () => {
  it('lets only the host remove someone, never themselves or a bot', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    expect(table.kick('c1', 0)).toBeNull()
    expect(table.kick('c0', 0)).toBeNull()
    expect(table.kick('c0', 3)).toBeNull()
    expect(table.kick('c0', 9)).toBeNull()
    expect(table.kick('c0', 1)).toEqual({ client: 'c1' })
    expect(snap('c0').players[1]!.name).toBeNull()
    expect(table.playerOf('c1')).toBeNull()
  })

  it('keeps a removed player out, by seat token and by account', () => {
    const env = new FakeEnv()
    const table = new Table('ABCD', env, () => {})
    table.join('c0', { name: 'Ann' })
    table.join('c1', { name: 'Bo' }, 'user-bo')
    const token = table.snapshotFor('c1')!.token
    table.kick('c0', 1)
    expect(table.canJoin(token)).toBe(false)
    expect(table.isBanned(token, null)).toBe(true)
    expect(table.isBanned(undefined, 'user-bo')).toBe(true)
    expect(table.join('c2', { name: 'Bo', token })).toBeNull()
    expect(table.join('c3', { name: 'Bo' }, 'user-bo')).toBeNull()
    expect(table.join('c4', { name: 'Cy' })).toBe(1)
  })

  it('mid-match hands the seat to a bot, keeping its score, and lets a newcomer take it', () => {
    const { table, snap } = setup(['Ann', 'Bo', 'Cy', 'Di'])
    table.start('c0')
    const score = snap('c0').match!.scores[1]
    // A dropped player can be removed too.
    table.drop('c2')
    expect(table.kick('c0', 2)).toEqual({ client: null })
    expect(table.kick('c0', 1)).toEqual({ client: 'c1' })
    expect(snap('c0').players[1]!.name).toBeNull()
    expect(snap('c0').match!.scores[1]).toBe(score)
    expect(table.openSeats()).toBe(2)
    expect(table.join('c9', { name: 'Ed' })).toBe(1)
  })
})

describe('pause', () => {
  /** Plays Ann's turns until a claim window with a countdown opens for her. */
  function untilClaim(env: FakeEnv, table: Table, snap: (c: string) => Snapshot) {
    for (let i = 0; i < 2000 && snap('c0').match!.claimMs === null; i++) {
      const m = snap('c0').match!
      if (m.legal.length && m.view!.phase.kind === 'discard') table.act('c0', { step: m.step, action: m.legal.find((a) => a.type === 'discard') })
      else env.advance(200)
    }
  }

  it('freezes bots, moves and the claim countdown until someone resumes', () => {
    const { env, table, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    untilClaim(env, table, snap)
    env.advance(3_000)
    table.pause('c1')
    const frozen = snap('c0').match!
    expect(frozen.paused).toBe(1)
    const before = state(table)
    env.advance(10 * 60_000)
    expect(state(table)).toBe(before)
    expect(snap('c0').match!.claimMs).toBe(frozen.claimMs)
    table.act('c0', { step: frozen.step, action: frozen.legal[0] })
    expect(state(table)).toBe(before)
    table.resume('c0')
    expect(snap('c0').match!.paused).toBeNull()
    env.advance(frozen.claimMs! - 1)
    expect(state(table)).toBe(before) // the countdown carried on from where it stopped
    env.advance(1)
    expect(state(table)).not.toBe(before)
  })

  it('can only be paused once at a time and not in the lobby', () => {
    const { table, snap } = setup(['Ann', 'Bo'])
    table.pause('c0')
    expect(snap('c0').match).toBeNull()
    table.start('c0')
    table.pause('c0')
    table.pause('c1')
    expect(snap('c1').match!.paused).toBe(0)
  })
})

describe('reactions', () => {
  it('stamps a seated player’s reaction with who sent it', () => {
    const { table } = setup(['Ann', 'Bo'])
    expect(table.react('c1', { reaction: 'fire' })).toEqual({ from: 1, reaction: 'fire' })
    expect(table.react('c0', { reaction: 'party', extra: 'x' })).toEqual({ from: 0, reaction: 'party' })
  })

  it('drops reactions from strangers and anything malformed', () => {
    const { table } = setup(['Ann'])
    expect(table.react('nobody', { reaction: 'fire' })).toBeNull()
    expect(table.react('c0', null)).toBeNull()
    expect(table.react('c0', 'fire')).toBeNull()
    expect(table.react('c0', { reaction: 'poop' })).toBeNull()
    expect(table.react('c0', { reaction: 'toString' })).toBeNull()
    expect(table.react('c0', {})).toBeNull()
  })

  it('limits how fast each player may react', () => {
    const { env, table } = setup(['Ann', 'Bo'])
    for (let i = 0; i < REACTION_BURST; i++) expect(table.react('c0', { reaction: 'clap' })).not.toBeNull()
    expect(table.react('c0', { reaction: 'clap' })).toBeNull() // too many
    expect(table.react('c1', { reaction: 'clap' })).not.toBeNull() // others are unaffected
    env.advance(REACTION_WINDOW_MS)
    expect(table.react('c0', { reaction: 'clap' })).not.toBeNull()
  })

  it('drops every reaction while the host has them switched off', () => {
    const { table } = setup(['Ann', 'Bo'])
    table.configure('c0', { reactions: false })
    expect(table.react('c1', { reaction: 'fire' })).toBeNull()
    table.configure('c0', { reactions: true })
    expect(table.react('c1', { reaction: 'fire' })).not.toBeNull()
  })
})

describe('voice memos', () => {
  const clip = (bytes = 100, mime = 'audio/webm;codecs=opus') => ({ mime, ms: 2000, data: new Uint8Array(bytes).fill(7) })

  it('stamps a seated player’s memo with who sent it', () => {
    const { table } = setup(['Ann', 'Bo'])
    const memo = table.voice('c1', clip())
    expect(memo).toEqual({ from: 1, mime: 'audio/webm;codecs=opus', ms: 2000, data: new Uint8Array(100).fill(7) })
    expect(table.voice('c0', { ...clip(), mime: 'audio/mp4', ms: 60_000 })).toMatchObject({ from: 0, mime: 'audio/mp4', ms: MAX_VOICE_MS })
  })

  it('drops memos from strangers and anything malformed or too big', () => {
    const { table } = setup(['Ann'])
    expect(table.voice('nobody', clip())).toBeNull()
    expect(table.voice('c0', null)).toBeNull()
    expect(table.voice('c0', clip(0))).toBeNull()
    expect(table.voice('c0', clip(MAX_VOICE_BYTES + 1))).toBeNull()
    expect(table.voice('c0', clip(10, 'text/html'))).toBeNull()
    expect(table.voice('c0', clip(10, 'audio/<script>'))).toBeNull()
    expect(table.voice('c0', { ...clip(), data: [1, 2, 3] })).toBeNull()
    expect(table.voice('c0', { ...clip(), ms: Number.NaN })).toBeNull()
    expect(table.voice('c0', clip(MAX_VOICE_BYTES))).not.toBeNull()
  })

  it('limits how often each player may talk', () => {
    const { env, table } = setup(['Ann', 'Bo'])
    expect(table.voice('c0', clip())).not.toBeNull()
    expect(table.voice('c0', clip())).toBeNull() // too soon
    expect(table.voice('c1', clip())).not.toBeNull() // others are unaffected
    let sent = 1
    for (let i = 0; i < 40; i++) {
      env.advance(VOICE_GAP_MS)
      if (table.voice('c0', clip())) sent++
    }
    expect(sent).toBe(VOICE_PER_MINUTE)
    env.advance(60_000)
    expect(table.voice('c0', clip())).not.toBeNull()
  })

  it('drops every memo while the host has voice switched off', () => {
    const { table } = setup(['Ann', 'Bo'])
    table.configure('c0', { voiceChat: false })
    expect(table.voice('c1', clip())).toBeNull()
    table.configure('c0', { voiceChat: true })
    expect(table.voice('c1', clip())).not.toBeNull()
  })
})

describe('accounts', () => {
  it('shows a verified account on the seat, keeps it through a drop, and follows sign-in and out', () => {
    const env = new FakeEnv()
    const table = new Table('ABCD', env, () => {})
    table.join('c0', { name: 'Ann' }, 'user-ann')
    table.join('c1', { name: 'Bo', userId: 'forged' } as never)
    const ids = () => table.snapshotFor('c0')!.players.map((p) => p.userId)
    expect(ids()).toEqual(['user-ann', null, null, null])
    table.identify('c1', 'user-bo')
    expect(ids()).toEqual(['user-ann', 'user-bo', null, null])
    table.identify('c1', null)
    expect(ids()).toEqual(['user-ann', null, null, null])
    table.leave('c1')
    expect(ids()).toEqual(['user-ann', null, null, null])
  })

  it('lists the accounts holding a seat, dropped or not', () => {
    const env = new FakeEnv()
    const table = new Table('ABCD', env, () => {})
    table.join('c0', { name: 'Ann' }, 'user-ann')
    table.join('c1', { name: 'Bo' }, 'user-bo')
    table.join('c2', { name: 'Cy' })
    expect(table.seatedUserIds()).toEqual(['user-ann', 'user-bo'])
    table.start('c0')
    table.drop('c1')
    expect(table.seatedUserIds()).toEqual(['user-ann', 'user-bo'])
    table.leave('c0')
    expect(table.seatedUserIds()).toEqual(['user-bo'])
  })
})

describe('recording finished matches', () => {
  /** Signed-in players join; the match skips ahead to its last hand unless `full`. */
  function start(players: [string, string | null][], full = false) {
    const env = new FakeEnv()
    const records: Parameters<NonNullable<TableEnv['onMatchEnd']>>[0][] = []
    env.onMatchEnd = (r) => records.push(r)
    let table!: Table
    const clients = players.map((_, i) => `c${i}`)
    table = new Table('ABCD', env, () => {})
    players.forEach(([name, userId], i) => table.join(clients[i]!, { name }, userId))
    const snap = (c: string) => table.snapshotFor(c)!
    table.configure('c0', { botLevels: [10, 10, 10, 10] })
    table.start('c0')
    if (!full) {
      const internals = table as unknown as { match: Match }
      internals.match = { ...internals.match, handIndex: 15 }
    }
    const finish = () => {
      for (let i = 0; i < 200_000 && !snap('c0').match!.final; i++) {
        autoplay(table, clients.filter((c) => table.playerOf(c) !== null), snap)
        if (!snap('c0').match!.final) env.advance(500)
      }
    }
    return { env, table, clients, snap, records, finish }
  }

  it('reports a whole match once, with every hand and its actions', () => {
    const { table, records, finish, snap } = start([['Ann', 'u-ann'], ['Bo', 'u-bo']], true)
    finish()
    expect(records).toHaveLength(1)
    const r = records[0]!
    expect(r.hands).toHaveLength(16)
    expect(r.actions).toHaveLength(16)
    expect(r.actions.every((a) => a.length > 0)).toBe(true)
    expect(r.scores).toEqual(snap('c0').match!.scores.map((s, p) => s + r.hands[15]!.deltas[p]!))
    expect(r.players.map((p) => [p.userId, p.bot, p.fullMatch])).toEqual([
      ['u-ann', false, true],
      ['u-bo', false, true],
      [null, true, false],
      [null, true, false],
    ])
    // Looking at the summary longer, or readying up, doesn't report it again.
    table.readyUp('c0')
    expect(records).toHaveLength(1)
    table.rematch('c0')
    expect(records).toHaveLength(1)
  })

  it('counts a player who dropped and came back, but not leavers, late joiners or account switches', () => {
    const { table, env, records, finish, snap } = start([['Ann', 'u-ann'], ['Bo', 'u-bo'], ['Cy', 'u-cy'], ['Guest', null]])
    // Bo drops and comes back with the seat token.
    const boToken = snap('c1').token
    table.drop('c1')
    env.advance(1000)
    table.join('c1b', { name: 'Bo', token: boToken }, 'u-bo')
    // Cy leaves; Di takes the seat over.
    table.leave('c2')
    table.join('c4', { name: 'Di' }, 'u-di')
    // The guest signs in mid-match.
    table.identify('c3', 'u-guest')
    finish()
    expect(records[0]!.players.map((p) => [p.userId, p.fullMatch])).toEqual([
      ['u-ann', true],
      ['u-bo', true],
      ['u-di', false],
      ['u-guest', false],
    ])
  })

  it('reports guests as not full-match players', () => {
    const { records, finish } = start([['Ann', null], ['Bo', 'u-bo']])
    finish()
    expect(records[0]!.players.map((p) => p.fullMatch)).toEqual([false, true, false, false])
  })
})

describe('restarts', () => {
  /** What a save looks like after a trip through the database. */
  const roundTrip = (t: Table): unknown => JSON.parse(JSON.stringify(t.save()))

  /** The table as a fresh server process would bring it back, on its own clock. */
  function restart(saved: unknown) {
    const env = new FakeEnv()
    env.time = 5_000_000
    let changes = 0
    const table = Table.restore('ABCD', env, () => changes++, saved)!
    expect(table).not.toBeNull()
    return { env, table, changes: () => changes }
  }

  /** What a player sees, minus who is connected right now. */
  const seen = (s: Snapshot) => ({ ...s, players: s.players.map((p) => ({ ...p, connected: null })), match: s.match && { ...s.match, returning: null, claimMs: null } })

  it('brings a match back exactly as it was: same seats, tokens, hands, step and scores (V65)', () => {
    const { env, table, snap } = setup(['Ann', 'Bo'])
    table.configure('c0', { botLevels: [20, 20, 3, 14] })
    table.start('c0')
    for (let i = 0; i < 40; i++) {
      autoplay(table, ['c0', 'c1'], snap)
      env.advance(500)
    }
    const before = { ann: snap('c0'), bo: snap('c1') }
    expect(before.ann.match!.step).toBeGreaterThan(5)

    const back = restart(roundTrip(table))
    expect(back.table.join('x0', { token: before.ann.token })).toBe(0)
    expect(back.table.join('x1', { token: before.bo.token })).toBe(1)
    expect(seen(back.table.snapshotFor('x0')!)).toEqual(seen(before.ann))
    expect(seen(back.table.snapshotFor('x1')!)).toEqual(seen(before.bo))
    expect(back.table.snapshotFor('x1')!.players.map((p) => p.connected)).toEqual([true, true, false, false])
    // Play carries on from there, whoever's turn it was.
    autoplay(back.table, ['x0', 'x1'], (c) => back.table.snapshotFor(c)!)
    back.env.advance(5_000)
    expect(back.table.snapshotFor('x0')!.match!.step).toBeGreaterThan(before.ann.match!.step)
  })

  it('gives every bot the old difficulty\'s level in a table saved before levels', () => {
    const { table } = setup(['Ann', 'Bo'])
    const saved = JSON.parse(JSON.stringify(roundTrip(table))) as SavedTable
    const { botLevels: _, ...settings } = saved.settings
    const back = restart({ ...saved, settings: { ...settings, difficulty: 'beginner' } })
    expect(back.table.settings.botLevels).toEqual(Array(4).fill(LEGACY_LEVELS.beginner))
    expect(back.table.settings).not.toHaveProperty('difficulty')
  })

  it('brings back a lobby, its settings and who the host removed (V67)', () => {
    const { table, snap } = setup(['Ann', 'Bo', 'Cy'])
    table.configure('c0', { rules: 'hk', claimSeconds: 60 })
    const cy = snap('c2').token
    table.kick('c0', 2)
    const back = restart(roundTrip(table))
    expect(back.table.phase).toBe('lobby')
    expect(back.table.canJoin(cy)).toBe(false)
    expect(back.table.join('x0', { token: snap('c0').token })).toBe(0)
    expect(back.table.snapshotFor('x0')!.settings).toMatchObject({ rules: 'hk', claimSeconds: 60 })
    expect(back.table.snapshotFor('x0')!.match).toBeNull()
  })

  it('holds play until the players who were here are back (V66)', () => {
    const { env, table, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    env.advance(3_000)
    const tokens = [snap('c0').token, snap('c1').token]
    const back = restart(roundTrip(table))
    back.table.join('x0', { token: tokens[0] })
    expect(back.table.snapshotFor('x0')!.match!.returning).toEqual([1])
    const held = state(back.table)
    back.env.advance(RESTORE_GRACE_MS - 1)
    expect(state(back.table)).toBe(held)
    back.table.join('x1', { token: tokens[1] })
    expect(back.table.snapshotFor('x0')!.match!.returning).toBeNull()
    expect(back.table.snapshotFor('x0')!.host).toBe(0)
    for (let i = 0; i < 50; i++) {
      autoplay(back.table, ['x0', 'x1'], (c) => back.table.snapshotFor(c)!)
      back.env.advance(1000)
    }
    expect(state(back.table)).not.toBe(held)
  })

  it('stops waiting after the grace period, and a bot covers whoever has not returned (V66)', () => {
    const { env, table, snap } = setup(['Ann', 'Bo'])
    table.start('c0')
    env.advance(3_000)
    const back = restart(roundTrip(table))
    back.table.join('x1', { token: snap('c1').token })
    // The host is expected back, so stays host for now.
    expect(back.table.snapshotFor('x1')!.host).toBe(0)
    const held = state(back.table)
    back.env.advance(RESTORE_GRACE_MS)
    expect(back.table.snapshotFor('x1')!.match!.returning).toBeNull()
    expect(back.table.snapshotFor('x1')!.host).toBe(1)
    for (let i = 0; i < 50; i++) {
      autoplay(back.table, ['x1'], (c) => back.table.snapshotFor(c)!)
      back.env.advance(1000)
    }
    expect(state(back.table)).not.toBe(held)
    // Ann's seat is still kept for her (V44): the newcomer gets a bot's.
    expect(back.table.join('x2', { name: 'Cy' })).toBe(2)
    expect(back.table.join('x0', { token: snap('c0').token })).toBe(0)
  })

  it('keeps every seat reserved for its player from the restart on (V44)', () => {
    const { env, table, snap } = setup(['Ann', 'Bo', 'Cy', 'Di'])
    table.start('c0')
    env.advance(RESERVE_MS * 2)
    const back = restart(roundTrip(table))
    expect(back.table.canJoin(undefined)).toBe(false)
    back.env.advance(RESERVE_MS)
    expect(back.table.canJoin(undefined)).toBe(true)
    expect(back.table.join('x3', { token: snap('c3').token })).toBe(3)
  })

  it('keeps the time a claim had left', () => {
    const { env, table, snap } = setup(['Ann'])
    table.start('c0')
    for (let i = 0; i < 2000 && snap('c0').match!.claimMs === null; i++) {
      const m = snap('c0').match!
      if (m.legal.length && m.view!.phase.kind === 'discard') table.act('c0', { step: m.step, action: m.legal.find((a) => a.type === 'discard') })
      else env.advance(200)
    }
    env.advance(3_000)
    const left = snap('c0').match!.claimMs!
    const back = restart(roundTrip(table))
    back.table.join('x0', { token: snap('c0').token })
    expect(back.table.snapshotFor('x0')!.match!.claimMs).toBe(left)
    const before = state(back.table)
    back.env.advance(left - 1)
    expect(state(back.table)).toBe(before)
    back.env.advance(1)
    expect(state(back.table)).not.toBe(before)
  })

  it('refuses a save from another version, or anything that is not one', () => {
    const { table } = setup(['Ann'])
    const env = new FakeEnv()
    expect(Table.restore('ABCD', env, () => {}, { ...table.save(), version: SAVED_TABLE_VERSION + 1 })).toBeNull()
    expect(Table.restore('ABCD', env, () => {}, null)).toBeNull()
    expect(Table.restore('ABCD', env, () => {}, 'nope')).toBeNull()
    expect(Table.restore('ABCD', env, () => {}, { version: SAVED_TABLE_VERSION })).toBeNull()
  })
})
