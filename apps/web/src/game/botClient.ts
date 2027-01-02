import type { Action } from '@mahjong/engine'
import type { BotRequest, BotResponse } from '@mahjong/bots'

/** A fresh number for one bot decision, from the browser's secure generator (walls are dealt from `Math.random`). */
function freshSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]!
}

/**
 * Promise wrapper around the bot worker. One worker serves every bot seat. Each decision gets its own
 * seed here, so callers can't tie a bot's dice to the wall or to another bot's.
 */
export class BotClient {
  private worker = new Worker(new URL('../bots/bot.worker.ts', import.meta.url), { type: 'module' })
  private nextId = 1
  private pending = new Map<number, (action: Action) => void>()

  constructor() {
    this.worker.onmessage = (event: MessageEvent<BotResponse>) => {
      const resolve = this.pending.get(event.data.id)
      this.pending.delete(event.data.id)
      resolve?.(event.data.action)
    }
  }

  decide(request: Omit<BotRequest, 'id' | 'seed'>): Promise<Action> {
    const id = this.nextId++
    return new Promise((resolve) => {
      this.pending.set(id, resolve)
      this.worker.postMessage({ ...request, id, seed: freshSeed() } satisfies BotRequest)
    })
  }

  dispose(): void {
    this.worker.terminate()
    this.pending.clear()
  }
}
