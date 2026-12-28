<script setup lang="ts">
import { computed } from 'vue'
import { MAX_LEVEL, MIN_LEVEL, oddsOf, type BotLevel } from '@mahjong/bots'
import { useI18n } from '../i18n/useI18n'

/** One bot's level: a slider with a step button either side, and what the level means. */
const level = defineModel<BotLevel>({ required: true })
defineProps<{ name: string }>()

const { t } = useI18n()
const odds = computed(() => oddsOf(level.value))
</script>

<template>
  <div class="level-picker">
    <strong class="level-picker__value">{{ t('level.n', { n: level }) }}</strong>
    <div class="level-picker__row">
      <button type="button" class="action" :disabled="level <= MIN_LEVEL" :aria-label="t('level.easier')" @click="level--">−</button>
      <input v-model.number="level" type="range" :min="MIN_LEVEL" :max="MAX_LEVEL" step="1" :aria-label="t('level.of', { name })" :aria-valuetext="t('level.n', { n: level })" />
      <button type="button" class="action" :disabled="level >= MAX_LEVEL" :aria-label="t('level.harder')" @click="level++">+</button>
    </div>
    <p class="result__note">{{ t('level.odds', odds) }}</p>
  </div>
</template>
