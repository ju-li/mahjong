import { describe, expect, it } from 'vitest'
import { BOT_LEVELS, LEGACY_LEVELS, LEVEL_ODDS, legacyLevel, levelChange, MAX_LEVEL, normalizeLevels, oddsOf } from './levels'

describe('bot levels', () => {
  it('run from half 2nd-best, half random to always best', () => {
    expect(BOT_LEVELS).toHaveLength(MAX_LEVEL)
    expect(oddsOf(1)).toEqual({ best: 0, second: 50, random: 50 })
    expect(oddsOf(20)).toEqual({ best: 100, second: 0, random: 0 })
  })

  it('sum to 100%, and each plays the best move more often and random ones no more often than the last', () => {
    LEVEL_ODDS.forEach((o, i) => {
      expect(o.best + o.second + o.random).toBe(100)
      const last = LEVEL_ODDS[i - 1]
      if (!last) return
      expect(o.best).toBeGreaterThan(last.best)
      expect(o.random).toBeLessThanOrEqual(last.random)
    })
  })

  it('replace the old named difficulties', () => {
    expect(legacyLevel('easy')).toBe(LEGACY_LEVELS.easy)
    for (const other of ['godlike', 'toString', 7, null, undefined]) expect(legacyLevel(other)).toBeNull()
  })

  it('fill in for bad or missing entries', () => {
    expect(normalizeLevels([5, 0, 21], [1, 2, 3])).toEqual([5, 2, 3])
    expect(normalizeLevels([5, 6.5], [1, 2, 3])).toEqual([5, 2, 3])
    expect(normalizeLevels('x', [1, 2, 3])).toEqual([1, 2, 3])
  })
})

describe('automatic difficulty (V69)', () => {
  it('moves one bot one level: the lowest up after a win, the highest down after a loss', () => {
    expect(levelChange([9, 7, 8], 12)).toEqual({ index: 1, from: 7, to: 8 })
    expect(levelChange([9, 7, 8], -12)).toEqual({ index: 0, from: 9, to: 8 })
    expect(levelChange([7, 7, 7], 1)).toEqual({ index: 0, from: 7, to: 8 })
  })

  it('changes nothing after an even match or at the limits', () => {
    expect(levelChange([9, 7, 8], 0)).toBeNull()
    expect(levelChange([20, 20, 20], 5)).toBeNull()
    expect(levelChange([1, 1, 1], -5)).toBeNull()
    expect(levelChange([20, 20, 19], 5)).toEqual({ index: 2, from: 19, to: 20 })
  })
})
