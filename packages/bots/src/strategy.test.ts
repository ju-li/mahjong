import { describe, expect, it } from 'vitest'
import { applyAction, legalActions, newHand, sameAction, viewFor, type GameState, type Seat } from '@mahjong/engine'
import { chooseAction } from './strategy'
import { MAX_LEVEL, MIN_LEVEL, type BotLevel } from './levels'

/** Play a hand where every seat is a bot. Returns every (request, action) pair. */
function playBots(seed: number, level: BotLevel) {
  let state: GameState = newHand({ seed, dealer: 0, prevailingWind: 'E' })
  const log: { seat: Seat; seed: number; action: ReturnType<typeof chooseAction> }[] = []
  for (let step = 0; state.phase.kind !== 'ended' && step < 2000; step++) {
    const seat = ([0, 1, 2, 3] as Seat[]).find((s) => legalActions(state, s).length > 0)!
    const legal = legalActions(state, seat)
    const req = { view: viewFor(state, seat), legal, level, seed: seed * 1000 + step }
    const action = chooseAction(req)
    expect(legal.some((a) => sameAction(a, action))).toBe(true)
    expect(chooseAction(req)).toEqual(action)
    if (legal.some((a) => a.type === 'win')) expect(action.type).toBe('win')
    log.push({ seat, seed: req.seed, action })
    state = applyAction(state, action)
  }
  return { state, log }
}

describe('bot strategy', () => {
  for (const level of [MIN_LEVEL, 10, MAX_LEVEL]) {
    it(`level ${level}: takes every win, only legal actions, deterministic, hands terminate`, () => {
      for (let seed = 1; seed <= 5; seed++) {
        const a = playBots(seed, level)
        expect(a.state.phase.kind).toBe('ended')
        expect(playBots(seed, level).log).toEqual(a.log)
      }
    })
  }
})

/** Points `stronger` nets over 30 seeded hands against `weaker`, seats alternating. */
function netScore(stronger: BotLevel, weaker: BotLevel): number {
  let net = 0
  for (let seed = 1; seed <= 30; seed++) {
    const levels: BotLevel[] = seed % 2 ? [weaker, stronger, weaker, stronger] : [stronger, weaker, stronger, weaker]
    let state: GameState = newHand({ seed, dealer: (seed % 4) as Seat, prevailingWind: 'E' })
    for (let step = 0; state.phase.kind !== 'ended'; step++) {
      const seat = ([0, 1, 2, 3] as Seat[]).find((s) => legalActions(state, s).length > 0)!
      const req = { view: viewFor(state, seat), legal: legalActions(state, seat), level: levels[seat]!, seed: seed * 7919 + step }
      state = applyAction(state, chooseAction(req))
    }
    const r = state.phase.kind === 'ended' ? state.phase.result : null
    if (r?.type === 'win') r.deltas.forEach((d, s) => levels[s] === stronger && (net += d))
  }
  return net
}

describe('bot strength', () => {
  it('level 20 outscores level 10 over 30 seeded hands (seats alternate)', () => {
    expect(netScore(20, 10)).toBeGreaterThan(0)
  })

  it('level 10 outscores level 1 over 30 seeded hands (seats alternate)', () => {
    expect(netScore(10, 1)).toBeGreaterThan(0)
  })
})
