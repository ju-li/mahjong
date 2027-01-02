import type { Action, PlayerView } from '@mahjong/engine'
import type { BotLevel } from './levels'

/** Main thread → bot worker. `id` pairs a reply with its request. */
export type BotRequest = {
  id: number
  view: PlayerView
  legal: Action[]
  level: BotLevel
  /** The bot's dice for this one decision: a fresh random number, unrelated to the wall's seed or any other bot's. */
  seed: number
}

/** Bot worker → main thread. */
export type BotResponse = {
  id: number
  action: Action
}
