import { expect, it } from 'vitest'
import { LEGACY_LEVELS, LEVEL_ODDS } from '@mahjong/bots'

const [doc] = Object.values(import.meta.glob('../../../docs/bot-levels.md', { query: '?raw', import: 'default', eager: true })) as [string]
/** Cells of every table row that starts with `| <something> |`. */
const rows = doc.split('\n').filter((l) => l.startsWith('|')).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))

it('docs/bot-levels.md lists the odds and old names the bots use (V70)', () => {
  const levels = rows.filter((r) => /^\d+$/.test(r[0]!)).map((r) => r.slice(0, 4))
  expect(levels).toEqual(LEVEL_ODDS.map((o, i) => [`${i + 1}`, `${o.best}%`, `${o.second}%`, `${o.random}%`]))
  const named = rows.filter((r) => r[0]!.toLowerCase() in LEGACY_LEVELS).map((r) => [r[0]!.toLowerCase(), Number(r[1])])
  expect(Object.fromEntries(named)).toEqual(LEGACY_LEVELS)
})
