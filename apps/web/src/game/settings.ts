import { computed, ref, watch } from 'vue'
import { isRuleSet, normalizeHouseRules, RULE_SETS, type HouseRulesFor, type RuleConfig, type RuleSet } from '@mahjong/engine'
import { LEGACY_LEVELS, legacyLevel, normalizeLevels, type BotLevel } from '@mahjong/bots'
import { DEFAULT_TERMS, normalizeTerms, type Terms } from '../i18n/terms'

/**
 * v2 came with house rules and terminology. Settings from v1 are not carried over on purpose:
 * every player goes through the new onboarding once (their name, face and language are kept).
 */
const STORAGE_KEY = 'mahjong.settings.v2'
const OLD_KEYS = ['mahjong.settings.v1']

export const CLAIM_TIMER_OPTIONS = [0, 20, 40, 60, 120] as const
export type ClaimSeconds = (typeof CLAIM_TIMER_OPTIONS)[number]
/** Rule sets in the pickers; only those the engine implements can be chosen. */
export const RULE_OPTIONS = [
  { id: 'mcr', playable: true },
  { id: 'hk', playable: true },
  { id: 'sg', playable: true },
  { id: 'riichi', playable: false },
  { id: 'taiwan', playable: false },
] as const

/** Scales every text size in the app (see the type scale in style.css). */
export const TEXT_SIZE_OPTIONS = ['normal', 'large', 'larger'] as const
export type TextSize = (typeof TEXT_SIZE_OPTIONS)[number]
/** Your hand's tiles, as a percentage of their original size (every other tile keeps its size). */
export const TILE_SIZE_OPTIONS = [125, 150, 200] as const
export type TileSize = (typeof TILE_SIZE_OPTIONS)[number]

/** House rules the player plays by default, kept per rule set so switching rule sets loses nothing. */
export type HouseByRules = HouseRulesFor

export type Settings = {
  claimSeconds: ClaimSeconds
  sound: boolean
  voice: boolean
  voiceChat: boolean
  /** Level of each solo bot: Bot 1, 2 and 3. */
  botLevels: BotLevel[]
  /** After each solo match, move one bot's level by how it went. */
  autoLevel: boolean
  rules: RuleSet
  house: HouseByRules
  textSize: TextSize
  tileSize: TileSize
  oneTapDiscard: boolean
  terms: Terms
}

export function standardHouseByRules(): HouseByRules {
  return normalizeHouseByRules(undefined)
}

/** New players start gently: easy bots, no claim timer, sound on, a hand half again as big, discards confirmed. */
export const DEFAULTS: Settings = {
  claimSeconds: 0,
  sound: true,
  voice: true,
  voiceChat: true,
  botLevels: [LEGACY_LEVELS.easy, LEGACY_LEVELS.easy, LEGACY_LEVELS.easy],
  autoLevel: true,
  rules: 'mcr',
  house: standardHouseByRules(),
  textSize: 'normal',
  tileSize: 150,
  oneTapDiscard: false,
  terms: DEFAULT_TERMS,
}

function normalizeHouseByRules(input: unknown): HouseByRules {
  const raw = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  return Object.fromEntries(RULE_SETS.map((rules) => [rules, normalizeHouseRules(rules, raw[rules])])) as HouseByRules
}

function read(key: string): Record<string, unknown> | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as unknown
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Valid settings from anything stored or synced; each bad or missing field falls back to its default. */
export function normalizeSettings(raw: Record<string, unknown> | null): Settings {
  // Settings from before bots had levels carry one named difficulty for all three.
  const named = legacyLevel(raw?.difficulty)
  const rules = raw?.rules
  return {
    claimSeconds: CLAIM_TIMER_OPTIONS.includes(raw?.claimSeconds as ClaimSeconds) ? (raw!.claimSeconds as ClaimSeconds) : DEFAULTS.claimSeconds,
    sound: typeof raw?.sound === 'boolean' ? raw.sound : DEFAULTS.sound,
    voice: typeof raw?.voice === 'boolean' ? raw.voice : DEFAULTS.voice,
    voiceChat: typeof raw?.voiceChat === 'boolean' ? raw.voiceChat : DEFAULTS.voiceChat,
    botLevels: normalizeLevels(raw?.botLevels, named === null ? DEFAULTS.botLevels : [named, named, named]),
    autoLevel: typeof raw?.autoLevel === 'boolean' ? raw.autoLevel : DEFAULTS.autoLevel,
    rules: isRuleSet(rules) ? rules : DEFAULTS.rules,
    house: normalizeHouseByRules(raw?.house),
    textSize: TEXT_SIZE_OPTIONS.includes(raw?.textSize as TextSize) ? (raw!.textSize as TextSize) : DEFAULTS.textSize,
    tileSize: TILE_SIZE_OPTIONS.includes(raw?.tileSize as TileSize) ? (raw!.tileSize as TileSize) : DEFAULTS.tileSize,
    oneTapDiscard: typeof raw?.oneTapDiscard === 'boolean' ? raw.oneTapDiscard : DEFAULTS.oneTapDiscard,
    terms: normalizeTerms(raw?.terms),
  }
}

export function load(): Settings {
  return normalizeSettings(read(STORAGE_KEY))
}

const initial = load()
/** True until a first-time player finishes onboarding; nothing is saved before then. */
const needsOnboarding = ref(read(STORAGE_KEY) === null)
/** App-wide player preferences, persisted per browser. */
const claimSeconds = ref<ClaimSeconds>(initial.claimSeconds)
const sound = ref(initial.sound)
/** Every player's moves are called out (吃, 碰, 北风…) with speech synthesis. */
const voice = ref(initial.voice)
/** Other players' push-to-talk memos play at online tables. */
const voiceChat = ref(initial.voiceChat)
/** Level of each solo bot (players 1–3); a change applies from that bot's next move. */
const botLevels = ref<BotLevel[]>(initial.botLevels)
/** After each solo match, one bot moves a level: up if you won, down if you lost. */
const autoLevel = ref(initial.autoLevel)
/** Rule set for new matches; a match in progress keeps the rules it started with. */
const rules = ref<RuleSet>(initial.rules)
/** House rules for new matches and the tables this player hosts, per rule set. */
const house = ref<HouseByRules>(initial.house)
/** The preferred rule set with its house rules. */
const ruleConfig = computed<RuleConfig>(() => ({ rules: rules.value, house: house.value[rules.value] }))
const textSize = ref<TextSize>(initial.textSize)
const tileSize = ref<TileSize>(initial.tileSize)
/** A tap on a tile discards it at once; otherwise the first tap lifts it and a second confirms. */
const oneTapDiscard = ref(initial.oneTapDiscard)
/** Chinese words the player prefers (和 or 胡, 点和 or 点炮…); display only. */
const terms = ref<Terms>(initial.terms)

/** Every setting as one plain object. */
function current(): Settings {
  return {
    claimSeconds: claimSeconds.value,
    sound: sound.value,
    voice: voice.value,
    voiceChat: voiceChat.value,
    botLevels: botLevels.value,
    autoLevel: autoLevel.value,
    rules: rules.value,
    house: house.value,
    textSize: textSize.value,
    tileSize: tileSize.value,
    oneTapDiscard: oneTapDiscard.value,
    terms: terms.value,
  }
}

watch(
  [claimSeconds, sound, voice, voiceChat, botLevels, autoLevel, rules, house, textSize, tileSize, oneTapDiscard, terms, needsOnboarding],
  () => {
    if (needsOnboarding.value) return
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(current()))
      for (const key of OLD_KEYS) localStorage.removeItem(key)
    } catch {
      // Not persisted; settings still apply for this visit.
    }
  },
  { immediate: true, deep: true },
)

watch(
  textSize,
  (size) => {
    if (typeof document !== 'undefined') document.documentElement.dataset.textSize = size
  },
  { immediate: true },
)

watch(
  tileSize,
  (size) => {
    if (typeof document !== 'undefined') document.documentElement.dataset.tileSize = String(size)
  },
  { immediate: true },
)

export function useSettings() {
  const finishOnboarding = () => {
    needsOnboarding.value = false
  }
  /** Apply a whole settings object at once (synced from the account). */
  const apply = (next: Settings) => {
    claimSeconds.value = next.claimSeconds
    sound.value = next.sound
    voice.value = next.voice
    voiceChat.value = next.voiceChat
    botLevels.value = [...next.botLevels]
    autoLevel.value = next.autoLevel
    rules.value = next.rules
    house.value = next.house
    textSize.value = next.textSize
    tileSize.value = next.tileSize
    oneTapDiscard.value = next.oneTapDiscard
    terms.value = next.terms
  }
  return { claimSeconds, sound, voice, voiceChat, botLevels, autoLevel, rules, house, ruleConfig, textSize, tileSize, oneTapDiscard, terms, needsOnboarding, finishOnboarding, apply, current }
}
