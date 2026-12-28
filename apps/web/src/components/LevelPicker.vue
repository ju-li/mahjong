<script setup lang="ts">
import { MAX_LEVEL, MIN_LEVEL, type BotLevel } from '@mahjong/bots'
import { useI18n } from '../i18n/useI18n'

/** One bot's level: a slider with a step button either side, and a link to what the levels mean. */
const level = defineModel<BotLevel>({ required: true })
defineProps<{ name: string }>()
defineEmits<{ explain: [] }>()

const { t } = useI18n()
</script>

<template>
  <div class="level-picker">
    <strong class="level-picker__value">{{ t('level.n', { n: level }) }}</strong>
    <div class="level-picker__row">
      <button type="button" class="action" :disabled="level <= MIN_LEVEL" :aria-label="t('level.easier')" @click="level--">−</button>
      <input v-model.number="level" type="range" :min="MIN_LEVEL" :max="MAX_LEVEL" step="1" :aria-label="t('level.of', { name })" :aria-valuetext="t('level.n', { n: level })" />
      <button type="button" class="action" :disabled="level >= MAX_LEVEL" :aria-label="t('level.harder')" @click="level++">+</button>
    </div>
    <button type="button" class="linklike level-picker__help" @click="$emit('explain')">{{ t('difficulty.explain') }}</button>
  </div>
</template>
