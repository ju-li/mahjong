import { expect, it, vi } from 'vitest'
import type { Seat } from '@mahjong/engine'
import { Table, type TableEnv } from './table'

/** The seed every bot decision was made with, and the seat that made it. */
const rolls = vi.hoisted(() => [] as { seat: Seat; seed: number }[])
vi.mock('@mahjong/bots', async (load) => {
  const bots = await load<typeof import('@mahjong/bots')>()
  const chooseAction: typeof bots.chooseAction = (req) => {
    rolls.push({ seat: req.view.seat, seed: req.seed })
    return bots.chooseAction(req)
  }
  return { ...bots, chooseAction }
})

it('V71: every bot decision takes its own number from the random source, never the wall seed or another roll', () => {
  const handedOut: number[] = []
  let time = 0
  let timers: { at: number; fn: () => void }[] = []
  const env: TableEnv = {
    setTimeout(fn, ms) {
      const timer = { at: time + ms, fn }
      timers.push(timer)
      return { clear: () => void (timers = timers.filter((t) => t !== timer)) }
    },
    now: () => time,
    random32() {
      const n = (handedOut.length + 1) * 1_000_003
      handedOut.push(n)
      return n
    },
    newToken: () => 'token',
  }
  const table = new Table('ABCD', env, () => {})
  table.join('c0', { name: 'Ann' })
  table.start('c0')
  const dealt = handedOut.length // avatars and the match (the wall)

  // Ann never touches anything: the bots, and the bot moves covering her idle turns, play the hand out.
  for (let i = 0; i < 5000 && table.snapshotFor('c0')!.match!.view!.phase.kind !== 'ended'; i++) {
    const next = timers.sort((a, b) => a.at - b.at).shift()!
    time = next.at
    next.fn()
  }

  expect(table.snapshotFor('c0')!.match!.view!.phase.kind).toBe('ended')
  expect(new Set(rolls.map((r) => r.seat)).size).toBe(4)
  // One fresh number per decision, in order, all drawn after the deal: none reused, none worked out from the wall's.
  expect(rolls.map((r) => r.seed)).toEqual(handedOut.slice(dealt))
  expect(new Set(handedOut).size).toBe(handedOut.length)
})
