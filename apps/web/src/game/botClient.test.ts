import { afterEach, describe, expect, it, vi } from 'vitest'
import { legalActions, newHand, viewFor, type Seat } from '@mahjong/engine'
import type { BotRequest } from '@mahjong/bots'
import { BotClient } from './botClient'

/** Stands in for the bot worker: keeps what it was sent and answers with the first legal action. */
const sent: BotRequest[] = []
class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null
  postMessage(request: BotRequest) {
    sent.push(request)
    queueMicrotask(() => this.onmessage?.({ data: { id: request.id, action: request.legal[0] } }))
  }
  terminate() {}
}

afterEach(() => {
  vi.unstubAllGlobals()
  sent.length = 0
})

describe('BotClient', () => {
  it('V71: gives every decision its own seed, whichever bot asks and however alike the requests', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    const wallRandom = vi.spyOn(Math, 'random')
    const s = newHand({ seed: 7, dealer: 0, prevailingWind: 'E' })
    const bots = new BotClient()
    for (let round = 0; round < 20; round++) {
      for (const seat of [1, 2, 3] as Seat[]) await bots.decide({ view: viewFor(s, seat), legal: legalActions(s, 0), level: 19 })
    }
    expect(sent).toHaveLength(60)
    expect(new Set(sent.map((r) => r.seed)).size).toBe(60)
    for (const r of sent) expect(Number.isInteger(r.seed) && r.seed >= 0 && r.seed < 2 ** 32).toBe(true)
    // Walls are dealt from Math.random; the bots' dice never touch it.
    expect(wallRandom).not.toHaveBeenCalled()
    wallRandom.mockRestore()
  })
})
