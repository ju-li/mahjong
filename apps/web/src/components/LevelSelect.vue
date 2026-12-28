<script setup lang="ts">
import { BOT_LEVELS, type BotLevel } from '@mahjong/bots'
import { useI18n } from '../i18n/useI18n'

/** A bot level from a list. `level` null = the bots it stands for differ. */
defineProps<{ level: BotLevel | null; label: string; disabled?: boolean }>()
const emit = defineEmits<{ change: [level: BotLevel] }>()

const { t } = useI18n()
</script>

<template>
  <select :value="level ?? ''" :disabled="disabled" :aria-label="label" @change="emit('change', Number(($event.target as HTMLSelectElement).value))">
    <option v-if="level === null" value="" disabled>{{ t('level.mixed') }}</option>
    <option v-for="l in BOT_LEVELS" :key="l" :value="l">{{ t('level.n', { n: l }) }}</option>
  </select>
</template>
