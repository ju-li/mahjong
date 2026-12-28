<script setup lang="ts">
import { computed, watch } from 'vue'
import { biteTotals, handDeltas, HANDS_PER_MATCH, type Player } from '@mahjong/engine'
import type { ReactionId, VoiceClip } from '@mahjong/protocol'
import GameTable from './GameTable.vue'
import HandResult from './HandResult.vue'
import { avatarSeeds, avatarSvg } from '../game/avatar'
import { useSettings } from '../game/settings'
import { useToasts } from '../game/useToasts'
import type { MatchSource } from '../game/source'
import { useI18n } from '../i18n/useI18n'

/** The table and the end-of-hand dialog for one match, local or online. */
const props = defineProps<{ source: MatchSource; openable?: boolean }>()
const emit = defineEmits<{ explain: [fanId: string]; editProfile: []; openPlayer: [player: Player] }>()

const { t } = useI18n()
const { oneTapDiscard } = useSettings()

const view = computed(() => props.source.view.value)
const result = computed(() => (view.value?.phase.kind === 'ended' ? view.value.phase.result : null))
const seatPlayers = computed(() => props.source.seatPlayers.value)
/** Names in table-seat order for this round. */
const seatNames = computed(() => seatPlayers.value.map((p) => props.source.playerNames.value[p]!))
/** Match totals in seat order, before the hand in play, plus any Singapore bites paid so far this hand. */
const seatScores = computed(() => {
  const bites = biteTotals(view.value?.bites)
  return seatPlayers.value.map((p, seat) => props.source.scores.value[p]! + (bites?.[seat] ?? 0))
})
/** Match totals in seat order, including the hand just finished (its bites too). */
const seatTotals = computed(() => {
  const deltas = result.value ? handDeltas(result.value) : [0, 0, 0, 0]
  return seatPlayers.value.map((p, seat) => props.source.scores.value[p]! + deltas[seat]!)
})
/** Each player's chosen face, or a random one fixed for the whole match. */
const playerAvatars = computed(() =>
  avatarSeeds(props.source.matchSeed.value).map((seed, p) => avatarSvg(props.source.avatarChoices.value[p] ?? seed)),
)
const seatAvatars = computed(() => seatPlayers.value.map((p) => playerAvatars.value[p]!))
/** Online, between hands: who is ready, in seat order. */
const seatReady = computed(() => {
  const r = props.source.readiness?.value
  return r ? seatPlayers.value.map((p) => r.ready[p]!) : undefined
})
const seatLevels = computed(() => seatPlayers.value.map((p) => props.source.botLevels.value[p] ?? null))
const handIndex = computed(() => props.source.handIndex.value)
/** Seat whose player is talking (a voice memo is playing), if any. */
const speakingSeat = computed(() => {
  const p = props.source.speaking?.value ?? null
  return p === null ? null : seatPlayers.value.indexOf(p)
})
/** Online: what the host allows at this table. */
const canReact = computed(() => !!props.source.react && props.source.chat?.value.reactions !== false)
const canVoice = computed(() => !!props.source.sendVoice && props.source.chat?.value.voiceChat !== false)
/** Online: emoji reactions floating up, by the seat of whoever sent them. */
const seatReactions = computed(() =>
  (props.source.reactions?.value ?? []).map((r) => ({ id: r.id, seat: seatPlayers.value.indexOf(r.player), reaction: r.reaction, drift: r.drift })),
)
/** Singapore: announce each bite as it is paid (including those from the deal). */
const toasts = useToasts()
watch(
  () => [handIndex.value, view.value?.bites?.length ?? 0] as const,
  ([hand, count], old) => {
    const from = old && old[0] === hand ? old[1] : 0
    const bites = view.value?.bites ?? []
    for (const b of bites.slice(from, count)) {
      const what = t(`bite.${b.kind}`)
      const n = b.units
      toasts.push({ text: b.seat === view.value!.seat ? t('toast.biteYou', { what, n }) : t('toast.bite', { name: seatNames.value[b.seat]!, what, n }) })
    }
  },
  { immediate: true },
)
const handLabel = computed(() => t('score.hand', { n: Math.min(handIndex.value + 1, HANDS_PER_MATCH), total: HANDS_PER_MATCH }))
</script>

<template>
  <GameTable
    v-if="view"
    :key="`${source.matchSeed.value}:${handIndex}`"
    :view="view"
    :actions="source.actions.value"
    :names="seatNames"
    :scores="seatScores"
    :avatars="seatAvatars"
    :levels="seatLevels"
    :hand-label="handLabel"
    :claim-remaining="source.claimRemaining.value"
    :openable="openable"
    :reactions="seatReactions"
    :can-react="canReact"
    :can-voice="canVoice"
    :speaking-seat="speakingSeat"
    @act="source.act"
    @react="(r: ReactionId) => source.react?.(r)"
    @voice="(clip: VoiceClip) => source.sendVoice?.(clip)"
    @edit-profile="emit('editProfile')"
    @open-player="(seat: number) => emit('openPlayer', seatPlayers[seat]!)"
  />
  <p v-if="view" class="keys-help">{{ t(oneTapDiscard ? 'keys.help' : 'keys.helpConfirm') }}</p>

  <HandResult
    v-if="view && result"
    :result="result"
    :view="view"
    :names="seatNames"
    :avatars="seatAvatars"
    :match-over="source.matchOver.value || handIndex === HANDS_PER_MATCH - 1"
    :final-scores="seatTotals"
    :ready="seatReady"
    :ready-button="source.readiness?.value?.button"
    @next="source.continueToNextHand()"
    @unready="source.unready?.()"
    @deal="source.deal?.()"
    @explain="(id: string) => emit('explain', id)"
  >
    <template #matchEnd><slot name="matchEnd" /></template>
  </HandResult>
</template>
