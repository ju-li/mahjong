<script setup lang="ts">
import { BOT_LEVELS, oddsOf } from '@mahjong/bots'
import { minimumFor, type RuleConfig } from '@mahjong/engine'
import { ruleKey } from '../i18n/ruleKeys'
import { useI18n } from '../i18n/useI18n'

/** How bot levels are chosen, and what changes from one level to the next. */
defineProps<{ config: RuleConfig }>()

const { t } = useI18n()
</script>

<template>
  <div class="tabs__body">
    <section class="guide__section">
      <h3>{{ t('difficulty.set.title') }}</h3>
      <p>{{ t('difficulty.set.body') }}</p>
      <p>{{ t('difficulty.auto') }}</p>
      <p>{{ t('difficulty.fair') }}</p>
    </section>
    <section class="guide__section">
      <h3>{{ t('difficulty.moves.title') }}</h3>
      <p>{{ t('difficulty.best', { min: t(ruleKey('difficulty.min', config.rules), { n: minimumFor(config) }) }) }}</p>
      <p>{{ t('difficulty.second') }}</p>
      <p>{{ t('difficulty.random') }}</p>
      <table class="level-table">
        <thead>
          <tr>
            <th scope="col">{{ t('difficulty.col.level') }}</th>
            <th scope="col">{{ t('difficulty.col.best') }}</th>
            <th scope="col">{{ t('difficulty.col.second') }}</th>
            <th scope="col">{{ t('difficulty.col.random') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="l in BOT_LEVELS" :key="l">
            <th scope="row">{{ l }}</th>
            <td>{{ oddsOf(l).best }}%</td>
            <td>{{ oddsOf(l).second }}%</td>
            <td>{{ oddsOf(l).random }}%</td>
          </tr>
        </tbody>
      </table>
    </section>
  </div>
</template>
