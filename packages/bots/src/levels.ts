/**
 * Bot levels 1–20. Every bot plays the same strategy; its level only sets how often it plays the
 * best move, the second-best one, or any legal move at random. `docs/bot-levels.md` documents
 * this table (a test keeps the two the same).
 */
export type BotLevel = number

export const MIN_LEVEL = 1
export const MAX_LEVEL = 20

/** Chance of each kind of move, in percent. Always sums to 100. */
export type MoveOdds = { best: number; second: number; random: number }

const odds = (best: number, second: number, random: number): MoveOdds => ({ best, second, random })

/** `LEVEL_ODDS[level - 1]`. */
export const LEVEL_ODDS: readonly MoveOdds[] = [
  odds(0, 50, 50),
  odds(5, 55, 40),
  odds(10, 60, 30),
  odds(15, 65, 20),
  odds(20, 65, 15),
  odds(25, 65, 10),
  odds(30, 62, 8),
  odds(35, 59, 6),
  odds(40, 55, 5),
  odds(45, 51, 4),
  odds(50, 47, 3),
  odds(55, 43, 2),
  odds(60, 39, 1),
  odds(65, 35, 0),
  odds(70, 30, 0),
  odds(75, 25, 0),
  odds(80, 20, 0),
  odds(85, 15, 0),
  odds(92, 8, 0),
  odds(100, 0, 0),
]

/** Every level, easiest first. */
export const BOT_LEVELS: readonly BotLevel[] = LEVEL_ODDS.map((_, i) => i + 1)

export function oddsOf(level: BotLevel): MoveOdds {
  return LEVEL_ODDS[level - 1]!
}

export const isLevel = (x: unknown): x is BotLevel => Number.isInteger(x) && (x as number) >= MIN_LEVEL && (x as number) <= MAX_LEVEL

/** The four named levels bots had before there were twenty. Older settings, tables, apps and match records still carry them. */
export type Difficulty = 'beginner' | 'easy' | 'medium' | 'hard'

/** The level that plays about as well as each old one. */
export const LEGACY_LEVELS: Readonly<Record<Difficulty, BotLevel>> = { beginner: 4, easy: 9, medium: 19, hard: 20 }

/** Level of an old named difficulty, or null if it isn't one. */
export function legacyLevel(difficulty: unknown): BotLevel | null {
  return typeof difficulty === 'string' && Object.hasOwn(LEGACY_LEVELS, difficulty) ? LEGACY_LEVELS[difficulty as Difficulty] : null
}

/** One bot's level changing; `index` is its place in the list given. */
export type LevelChange = { index: number; from: BotLevel; to: BotLevel }

/**
 * Automatic difficulty: after a match the player won (`points` above zero) the lowest bot goes up
 * one level; after one they lost, the highest goes down one. The first of equals moves. Null when
 * nothing changes: an even result, or every bot is at the limit already.
 */
export function levelChange(levels: readonly BotLevel[], points: number): LevelChange | null {
  if (points === 0 || levels.length === 0) return null
  const from = points > 0 ? Math.min(...levels) : Math.max(...levels)
  const to = from + Math.sign(points)
  return isLevel(to) ? { index: levels.indexOf(from), from, to } : null
}

/** The levels with the bot at `index` set to `level`. */
export function withLevel(levels: readonly BotLevel[], index: number, level: BotLevel): BotLevel[] {
  return levels.map((l, i) => (i === index ? level : l))
}

/** Levels from anything stored or received, one per entry of `fallback`, which fills in for bad or missing ones. */
export function normalizeLevels(raw: unknown, fallback: readonly BotLevel[]): BotLevel[] {
  return fallback.map((level, i) => (Array.isArray(raw) && isLevel(raw[i]) ? raw[i] : level))
}
