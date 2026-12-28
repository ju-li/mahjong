<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { houseDiff, isRuleSet, isStandard, sameConfig, type HouseRules, type RuleConfig } from '@mahjong/engine'
import type { TableSettings } from '@mahjong/protocol'
import { withLevel, type BotLevel } from '@mahjong/bots'
import FeedbackDialog from './components/FeedbackDialog.vue'
import FriendsDialog from './components/FriendsDialog.vue'
import MenuIcon from './components/MenuIcon.vue'
import LevelSelect from './components/LevelSelect.vue'
import Lobby from './components/Lobby.vue'
import MatchScreen from './components/MatchScreen.vue'
import Onboarding, { type OnboardingChoice } from './components/Onboarding.vue'
import HouseRulesDialog from './components/house/HouseRulesDialog.vue'
import TermsPicker from './components/TermsPicker.vue'
import OnlineDialog from './components/OnlineDialog.vue'
import PlayerCard from './components/PlayerCard.vue'
import ProfilePage from './components/ProfilePage.vue'
import RulesDialog, { type RulesTab } from './components/RulesDialog.vue'
import ToastStack from './components/ToastStack.vue'
import ChatSwitches from './components/ChatSwitches.vue'
import { track } from './game/analytics'
import { loadLatestVersion } from './game/appUpdate'
import { friendsCount, parseFriendCode, seatChanges } from './game/friends'
import { signed } from './game/stats'
import { useInstall } from './game/install'
import { shareInvite } from './game/invite'
import { CLAIM_TIMER_OPTIONS, RULE_OPTIONS, TEXT_SIZE_OPTIONS, TILE_SIZE_OPTIONS, useSettings } from './game/settings'
import { useMatch } from './game/useMatch'
import { useOnline } from './game/useOnline'
import { useProfile } from './game/profile'
import { useAccount } from './game/useAccount'
import { useSocial } from './game/useSocial'
import { useToasts } from './game/useToasts'
import { useI18n } from './i18n/useI18n'

/** Address hash while the profile page is open, so the browser's Back button closes it. */
const PROFILE_HASH = '#profile'
/** The same for Settings where it is a full-screen page. */
const SETTINGS_HASH = '#settings'
/** The staging site carries a Beta badge on the logo so it is never mistaken for production. */
const isStaging = location.hostname === 'staging.mommymahjong.com'

const { t, toggle, locale, isZh } = useI18n()

/** Rules dialog (how to play + fan list tabs); `focus` is the fan to show on the fan list. */
const rulesDialog = ref<{ tab: RulesTab; focus?: string } | null>(null)

const { claimSeconds, sound, voice, voiceChat, textSize, tileSize, oneTapDiscard, botLevels, autoLevel, needsOnboarding, finishOnboarding, rules: preferredRules, house: preferredHouse, ruleConfig, terms } = useSettings()
const online = useOnline()
const { snapshot, isHost, link } = online
/** At an online table (lobby or match); the solo match waits meanwhile. */
const atTable = computed(() => snapshot.value !== null)
/** Your profile page (name, face, stats, history, leaderboards); opened by clicking your own badge or seat, or the account button. */
const profileOpen = ref(location.hash === PROFILE_HASH)
/** Phones and tablets (touch screens of any size) show Settings as a full-screen page; elsewhere it is a dialog. */
const settingsPageQuery = window.matchMedia('(max-width: 640px), (pointer: coarse)')
const settingsPage = ref(settingsPageQuery.matches)
const onSettingsPageChange = () => void (settingsPage.value = settingsPageQuery.matches)
onMounted(() => settingsPageQuery.addEventListener('change', onSettingsPageChange))
onBeforeUnmount(() => settingsPageQuery.removeEventListener('change', onSettingsPageChange))
const settingsOpen = ref(location.hash === SETTINGS_HASH)
/** Another player's card (by player index): a bot's level, or a person to add as a friend (online). */
const playerCard = ref<number | null>(null)
// Solo play waits while you are at an online table, a page (your profile, Settings) hides the table, or a bot's card is open.
const solo = useMatch(computed(() => atTable.value || profileOpen.value || playerCard.value !== null || (settingsOpen.value && settingsPage.value)))
const { rules, resumed, inProgress, startNewMatch, keepGoing, nextLevelChange } = solo
/** The match on screen. */
const source = computed(() => (atTable.value ? online.source : solo))
const view = computed(() => source.value.view.value)
const shownRules = computed(() => source.value.rules.value)
const shownConfig = computed<RuleConfig>(() => ({ rules: shownRules.value, house: source.value.house.value }))
/** Rule set in the top bar, marked when the table plays house rules. */
const rulesLabel = computed(() => `${t(`rules.short.${shownRules.value}`)}${isStandard(shownConfig.value) ? '' : ` · ${t('house.custom')}`}`)

function openProfile() {
  if (profileOpen.value) return
  profileOpen.value = true
  history.pushState(null, '', `${location.pathname}${location.search}${PROFILE_HASH}`)
}
function closeProfile() {
  if (!profileOpen.value) return
  profileOpen.value = false
  if (location.hash === PROFILE_HASH) history.back()
}
function openSettings() {
  if (settingsOpen.value) return
  settingsOpen.value = true
  if (settingsPage.value) history.pushState(null, '', `${location.pathname}${location.search}${SETTINGS_HASH}`)
}
function closeSettings() {
  if (!settingsOpen.value) return
  settingsOpen.value = false
  if (location.hash === SETTINGS_HASH) history.back()
}
/** The page takes focus, so Escape, Tab and screen readers start there. */
const settingsEl = ref<HTMLElement | null>(null)
watch(settingsEl, (el) => {
  if (settingsPage.value) el?.focus()
})
function onPopState() {
  profileOpen.value = location.hash === PROFILE_HASH
  settingsOpen.value = location.hash === SETTINGS_HASH
}
onMounted(() => window.addEventListener('popstate', onPopState))
onBeforeUnmount(() => window.removeEventListener('popstate', onPopState))

/** A changed profile reaches the online table and your account straight away. */
function profileSaved() {
  if (atTable.value) online.sendProfile()
  if (account.signedIn.value) social.saveProfile()
}

/** Optional accounts and friends; everything above works without them. */
const account = useAccount()
const social = useSocial()
const friendsOpen = ref(false)
const friendsLabel = computed(() => {
  if (!account.signedIn.value || !social.friends.value) return t('friends.open')
  const { key, n } = friendsCount(social.friends.value.friends)
  return t(key, { n })
})
const onlineFriends = computed(() => social.friends.value?.friends.some((f) => f.state === 'friend' && f.online) ?? false)
const incomingRequests = computed(() => social.friends.value?.friends.filter((f) => f.state === 'incoming').length ?? 0)

const cardSlot = computed(() => (playerCard.value === null ? null : (snapshot.value?.players[playerCard.value] ?? null)))
/** Sitting down at a table, or leaving it, closes the card: its player is someone else there. */
watch(atTable, () => (playerCard.value = null))
/** Set the level of the bot playing a player's seat, from its next move. */
function setBotLevel(player: number, level: BotLevel) {
  if (snapshot.value) online.configure({ botLevels: withLevel(snapshot.value.settings.botLevels, player, level) })
  else botLevels.value = withLevel(botLevels.value, player - 1, level)
}
/** The level all solo bots share, or null if they differ. */
const sharedLevel = computed(() => (botLevels.value.every((l) => l === botLevels.value[0]) ? botLevels.value[0]! : null))

/** Short messages at the bottom of the screen, e.g. after opening a friend invite link. */
const toasts = useToasts()
const showNotice = (text: string) => void toasts.push({ text })
watch(social.inviteResult, (r) => {
  if (!r) return
  if (r.ok) showNotice(t('friends.nowFriends', { name: r.name }))
  else showNotice(t(r.error === 'self' ? 'friends.inviteOwn' : r.error === 'limit' ? 'friends.limit' : 'friends.inviteUnknown'))
  social.inviteResult.value = null
})
watch(social.lastError, (e) => {
  if (e === 'limit') showNotice(t('friends.limit'))
  social.lastError.value = null
})

/** Host / join dialog; opened from the top bar or by an invite link. */
const onlineOpen = ref(false)
const inviteCode = ref<string | undefined>()

/** Host a table under your default rules and house rules. */
async function hostWithDefaults(): Promise<string | null> {
  const code = await online.host()
  if (code) online.configure({ rules: preferredRules.value, house: preferredHouse.value[preferredRules.value] })
  return code
}
async function hostTable() {
  if (await hostWithDefaults()) onlineOpen.value = false
}

/** Host's table settings; another rule set brings the host's own house rules for it. */
function configureTable(update: Partial<TableSettings>) {
  online.configure(update.rules && !update.house ? { ...update, house: preferredHouse.value[update.rules] } : update)
}

/** The table's house rules: the host edits them (now, or from the next hand mid-match), everyone else reviews them. */
const tableHouseOpen = ref(false)
function saveTableHouse(house: HouseRules, asDefault: boolean) {
  tableHouseOpen.value = false
  const rules = snapshot.value?.settings.rules
  if (!rules) return
  online.configure({ house })
  if (asDefault) preferredHouse.value = { ...preferredHouse.value, [rules]: house }
}
/** Mid-match, the host's changes wait for the next hand. */
const houseFromNextHand = computed(() => {
  const s = snapshot.value
  const v = online.source.view.value
  return !!s && s.phase === 'playing' && !!v && !sameConfig({ rules: s.settings.rules, house: s.settings.house }, v)
})

/** Invite links wait behind onboarding: the table code to offer at its end, and a friend invite to show. */
const pendingRoom = ref<string | null>(null)
const pendingFriend = ref(false)
async function joinTable(code: string) {
  if (await online.join(code, true)) onlineOpen.value = false
}

/** Sign-in players can invite friends to the table they are at. */
const canInviteFriends = computed(() => account.signedIn.value && social.connected.value)

/** Join a friend's table from an invite or the friends list, leaving yours first if you agree. */
async function joinFriendTable(code: string) {
  const current = snapshot.value?.code ?? null
  if (current === code) return
  if (current !== null && !window.confirm(t('tableInvite.confirmSwitch', { code }))) return
  friendsOpen.value = false
  if (current !== null) await online.leave()
  if (!(await online.join(code, true))) {
    const error = online.error.value
    showNotice(error ? `${t('tableInvite.joinFailed', { code })} ${t(`online.error.${error}`)}` : t('tableInvite.joinFailed', { code }))
  }
}

/** From solo: host a new table and ask a friend to it in one go. */
async function playWithFriend(userId: string) {
  friendsOpen.value = false
  if (atTable.value) return
  // Use the code from hosting itself: the table's first snapshot may not have arrived yet.
  const code = await hostWithDefaults()
  if (!code) {
    const error = online.error.value
    if (error) showNotice(t(`online.error.${error}`))
    return
  }
  social.inviteWhenSeated(userId, code)
}

/** Host: remove a player from the table, after checking. */
function removePlayer(p: number) {
  const name = online.playerNames.value[p] ?? snapshot.value?.players[p]?.name ?? ''
  if (!window.confirm(t('lobby.confirmRemove', { name }))) return
  online.kick(p)
  playerCard.value = null
}
watch(online.removedFrom, (code) => {
  if (!code) return
  toasts.push({ text: t('toast.removed', { code }), sticky: true })
  online.removedFrom.value = null
})

const inviteKey = (code: string) => `table-invite:${code}`
social.on('tableInvite', (invite) => {
  if (snapshot.value?.code === invite.code) return
  toasts.push({
    key: inviteKey(invite.code),
    text: t('tableInvite.received', { name: invite.from.name, code: invite.code }),
    sticky: true,
    actions: [{ label: t('friends.join'), primary: true, run: () => void joinFriendTable(invite.code) }],
  })
})
social.on('tableInviteResult', (r) => {
  const name = r.name ?? ''
  showNotice(r.ok ? t('tableInvite.sent', { name }) : t(`tableInvite.error.${r.error}`, { name }))
})
social.on('friendRequest', (f) => {
  toasts.push({
    key: `friend-request:${f.userId}`,
    text: t('toast.friendRequest', { name: f.name }),
    sticky: true,
    actions: [{ label: t('friends.accept'), primary: true, run: () => social.respond(f.userId, true) }],
  })
})

/** Joining a table with house rules, or its host changing them, gets a notice you can review. */
let tableHouse: { code: string; house: string } | null = null
watch(snapshot, (s) => {
  if (!s) return void (tableHouse = null)
  const house = JSON.stringify(s.settings.house)
  const before = tableHouse?.code === s.code ? tableHouse.house : null
  tableHouse = { code: s.code, house }
  if (s.you === s.host || before === house) return
  const n = houseDiff({ rules: s.settings.rules, house: s.settings.house }).length
  const review = [{ label: t('house.review'), primary: true, run: () => void (tableHouseOpen.value = true) }]
  if (before === null) {
    if (n > 0) toasts.push({ key: 'house-rules', text: t('toast.houseRules', { n }), actions: review })
  } else toasts.push({ key: 'house-rules', text: t(s.phase === 'playing' ? 'toast.houseChangedNextHand' : 'toast.houseChanged', { name: hostName.value }), actions: review })
})

/** Friends sitting down at or leaving your table get a passing mention. */
let seated: { code: string; users: Set<string> } | null = null
watch(snapshot, (s) => {
  if (!s) return void (seated = null)
  // Invites to the table you are now at are done with.
  toasts.dismissKey(inviteKey(s.code))
  const users = new Set(s.players.flatMap((p, i) => (p.userId && i !== s.you ? [p.userId] : [])))
  const before = seated?.code === s.code ? seated.users : null
  seated = { code: s.code, users }
  if (!before) return
  const friends = new Map((social.friends.value?.friends ?? []).filter((f) => f.state === 'friend').map((f) => [f.userId, f.name]))
  const { joined, left } = seatChanges(before, users)
  for (const id of joined) if (friends.has(id)) showNotice(t('toast.friendJoined', { name: friends.get(id)! }))
  for (const id of left) if (friends.has(id)) showNotice(t('toast.friendLeft', { name: friends.get(id)! }))
})
function leaveTable() {
  if (snapshot.value?.phase === 'lobby' || window.confirm(t('lobby.confirmLeave'))) void online.leave()
}
/** Lost the table: go solo on the player's say-so, without the leave-table confirmation. */
const playSolo = () => void online.leave()
/** The table chip in the top bar shares the invite link, like the lobby's share button. */
const codeCopied = ref(false)
async function shareTable() {
  if (!snapshot.value || (await shareInvite(snapshot.value.code, t)) !== 'copied') return
  codeCopied.value = true
  setTimeout(() => (codeCopied.value = false), 2000)
}
const pausedBy = computed(() => online.source.pausedBy?.value ?? null)
const waitingFor = online.waitingFor
/** "Ann, Bo and Cy" in the UI language. */
const listNames = (names: string[]) => new Intl.ListFormat(locale.value, { type: 'conjunction' }).format(names)
/** On a break: someone paused the online table, or you paused your solo match. */
const onBreak = computed(() => (atTable.value ? pausedBy.value !== null : solo.onBreak.value))
/** Pausing makes sense while a hand is being played. */
const canPause = computed(() => {
  if (onBreak.value || !view.value || view.value.phase.kind === 'ended') return false
  return atTable.value ? snapshot.value?.phase === 'playing' : !needsOnboarding.value
})
const pause = () => (atTable.value ? online.pause() : solo.pause())
const resume = () => (atTable.value ? online.resume() : solo.resume())
/** Name of whoever's voice memo is playing. */
const speakingName = computed(() => {
  const p = online.speaking.value
  return p === null ? null : (online.playerNames.value[p] ?? null)
})
const hostName = computed(() => {
  const s = snapshot.value
  return s ? (s.players[s.host]?.name ?? '') : ''
})
/** End of an online match: the host takes everyone back to the lobby; others may leave. */
function onlineMatchDone() {
  if (isHost.value) online.restart()
  else void online.leave()
}

onMounted(async () => {
  // Back from Logto's sign-in page, or a saved session: settles who the player is (guests: instantly).
  await account.init()
  social.start()
  const params = new URLSearchParams(location.search)
  // Friend invite link (?friend=code): befriend its owner now, or once signed in.
  const friendCode = parseFriendCode(params.get('friend'))
  if (params.has('friend')) params.delete('friend')
  if (friendCode && account.enabled) {
    social.openInvite(friendCode)
    if (!account.signedIn.value) {
      if (needsOnboarding.value) pendingFriend.value = true
      else friendsOpen.value = true
    }
  }
  // Invite link (?room=KJXW): open the join dialog with the code filled in, then tidy the address bar.
  // A first-time player is offered the table at the end of onboarding instead.
  const room = params.get('room')
  if (room) {
    if (needsOnboarding.value) pendingRoom.value = room.toUpperCase()
    else {
      inviteCode.value = room.toUpperCase()
      onlineOpen.value = true
    }
    params.delete('room')
  } else if (!needsOnboarding.value) {
    void online.rejoin()
  }
  const rest = params.toString()
  if (rest !== location.search.slice(1)) history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`)
})

/**
 * The top bar is the title on the left and a toggle on the right that drops down every control
 * (with Friends beside it on wider screens). On phones the title opens the menu too.
 */
const narrowQuery = window.matchMedia('(max-width: 640px)')
const narrow = ref(narrowQuery.matches)
const navOpen = ref(false)
function onNarrowChange() {
  narrow.value = narrowQuery.matches
  navOpen.value = false
}
/** Picking an action closes the menu. */
function closeNavAfterAction(e: Event) {
  if ((e.target as Element).closest('button')) navOpen.value = false
}

/** The menu closes on a click outside it or Escape; Settings on Escape. */
const topbar = ref<HTMLElement | null>(null)
/** From Settings or a bot's card, the difficulty explainer opens in place of the dialog. */
function showDifficulty() {
  closeSettings()
  playerCard.value = null
  rulesDialog.value = { tab: 'difficulty' }
}
function closeMenus(e: Event) {
  const escape = e instanceof KeyboardEvent && e.key === 'Escape'
  if (escape && settingsOpen.value) closeSettings()
  else if (navOpen.value && (e instanceof KeyboardEvent ? escape : !topbar.value?.contains(e.target as Node))) navOpen.value = false
}
onMounted(() => {
  document.addEventListener('pointerdown', closeMenus)
  document.addEventListener('keydown', closeMenus)
  narrowQuery.addEventListener('change', onNarrowChange)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', closeMenus)
  document.removeEventListener('keydown', closeMenus)
  narrowQuery.removeEventListener('change', onNarrowChange)
})

function confirmNewMatch() {
  if (!inProgress() || window.confirm(t('app.confirmNewMatch'))) startNewMatch()
}

/**
 * Set up: deal the solo match again under the chosen rules (a match restored from before is
 * only abandoned if the player agrees; their choices stay the default either way), then do what
 * they picked.
 */
function onboardingDone(choice: OnboardingChoice) {
  const next = ruleConfig.value
  finishOnboarding()
  track('onboarding_finished', choice)
  if (!sameConfig(next, solo.config.value) && (!resumed || !inProgress() || window.confirm(t('app.confirmRules')))) startNewMatch(next)
  if (pendingFriend.value) friendsOpen.value = true
  pendingFriend.value = false
  if (choice === 'host') void hostTable()
  else if (choice === 'join') {
    inviteCode.value = pendingRoom.value ?? undefined
    onlineOpen.value = true
  } else if (choice === 'signIn') void account.signIn()
  pendingRoom.value = null
}

/** Switching rules starts a new match (with that rule set's house rules), after confirming if one is under way. */
function changeRules(e: Event) {
  const select = e.target as HTMLSelectElement
  const next = select.value
  if (isRuleSet(next) && next !== rules.value && (!inProgress() || window.confirm(t('app.confirmRules')))) startNewMatch({ rules: next, house: preferredHouse.value[next] })
  else select.value = rules.value
}

/** House rules for new solo matches and hosted tables; saving them restarts a solo match that plays other rules. */
const houseOpen = ref(false)
const houseChanges = computed(() => houseDiff(ruleConfig.value).length)
function saveHouse(next: HouseRules) {
  houseOpen.value = false
  const config = { rules: preferredRules.value, house: next }
  preferredHouse.value = { ...preferredHouse.value, [config.rules]: next }
  if (!atTable.value && !sameConfig(config, solo.config.value) && (!inProgress() || window.confirm(t('app.confirmRules')))) startNewMatch(config)
}

/** Feedback form; what it attaches is captured when it opens. */
const feedbackOpen = ref(false)
const profile = useProfile()
/** Settings and whereabouts for the report, plus the game: all of it at a solo table, your view (and code) online. */
function captureFeedback() {
  const s = snapshot.value
  const app = {
    locale: locale.value,
    profile: { name: profile.name.value, avatar: profile.avatar.value },
    settings: {
      rules: preferredRules.value,
      house: preferredHouse.value,
      terms: terms.value,
      botLevels: botLevels.value,
      autoLevel: autoLevel.value,
      claimSeconds: claimSeconds.value,
      sound: sound.value,
      voice: voice.value,
      voiceChat: voiceChat.value,
      textSize: textSize.value,
      tileSize: tileSize.value,
      oneTapDiscard: oneTapDiscard.value,
    },
    screen: atTable.value ? `online ${s?.phase}` : 'solo',
    onBreak: onBreak.value,
    link: link.value,
    onlineError: online.error.value,
    needsOnboarding: needsOnboarding.value,
  }
  if (s) {
    // The seat token is a password for the seat; everything else the player could see goes along.
    const { token: _token, ...seen } = s
    return { app, game: { mode: 'online', snapshot: seen }, tableCode: s.code }
  }
  return { app, game: { mode: 'solo', botLevels: botLevels.value, ...solo.debugState() } }
}

/** Install as an app; iOS has no prompt, so explain the Share menu route instead. */
const { canInstall, install } = useInstall()
async function installApp() {
  if (!(await install())) window.alert(t('app.installIos'))
}

/** Reload onto the newest deploy (installed PWAs can otherwise linger on an old build). */
const updating = ref(false)
async function loadLatest() {
  updating.value = true
  if (!(await loadLatestVersion())) {
    updating.value = false
    window.alert(t('app.loadLatestOffline'))
  }
}
</script>

<template>
  <main class="app">
    <header ref="topbar" class="topbar" :class="{ 'topbar--narrow': narrow, 'topbar--open': navOpen }">
      <h1>
        <button
          v-if="narrow"
          type="button"
          class="topbar__title"
          :aria-expanded="navOpen"
          aria-controls="topbar-controls"
          @click="navOpen = !navOpen"
        >
          <span class="topbar__mark">
            <img class="topbar__logo" src="/icon.svg" alt="" width="32" height="32" />
            <span v-if="isStaging" class="topbar__beta">{{ t('app.beta') }}</span>
          </span>
          {{ t('app.title') }} <small>{{ rulesLabel }}</small>
        </button>
        <template v-else>
          <span class="topbar__mark">
            <img class="topbar__logo" src="/icon.svg" alt="" width="32" height="32" />
            <span v-if="isStaging" class="topbar__beta">{{ t('app.beta') }}</span>
          </span>
          {{ t('app.title') }} <small>{{ rulesLabel }}</small>
        </template>
        <button
          v-if="snapshot"
          type="button"
          class="topbar__code"
          :title="codeCopied ? t('lobby.copied') : t('lobby.share')"
          :aria-label="`${t('lobby.table')} ${snapshot.code}: ${codeCopied ? t('lobby.copied') : t('lobby.share')}`"
          @click="shareTable"
        >
          {{ t('lobby.table') }} {{ snapshot.code }}
          <svg class="topbar__share" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
            <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
          </svg>
        </button>
      </h1>
      <div class="topbar__end">
        <button v-if="!narrow && account.enabled" class="action action--quiet-light" @click="friendsOpen = true">
          <MenuIcon name="friends" /><span v-if="onlineFriends" class="topbar__online" aria-hidden="true" />{{ friendsLabel }}
          <span v-if="incomingRequests" class="topbar__badge" :aria-label="t('friends.requestsWaiting', { n: incomingRequests })">{{ incomingRequests }}</span>
        </button>
        <button
          v-if="!narrow"
          type="button"
          class="action action--quiet-light topbar__menu"
          :aria-expanded="navOpen"
          aria-controls="topbar-controls"
          @click="navOpen = !navOpen"
        >
          <MenuIcon name="menu" />{{ t('app.menu') }}
        </button>
        <button
          v-else
          type="button"
          class="topbar__toggle"
          :aria-label="t('app.menu')"
          :aria-expanded="navOpen"
          aria-controls="topbar-controls"
          @click="navOpen = !navOpen"
        >
          <svg class="topbar__chevron" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>
      <div v-show="navOpen" id="topbar-controls" class="topbar__controls" @click="closeNavAfterAction">
        <div class="topbar__group">
          <template v-if="atTable">
            <button class="action" @click="leaveTable"><MenuIcon name="leave" />{{ t('lobby.leave') }}</button>
            <button class="action action--quiet-light" @click="tableHouseOpen = true"><MenuIcon name="rules" />{{ t('house.title') }}</button>
            <button v-if="canInviteFriends" class="action action--quiet-light" @click="friendsOpen = true"><MenuIcon name="friends" />{{ t('tableInvite.button') }}</button>
          </template>
          <template v-else>
            <button class="action" @click="confirmNewMatch"><MenuIcon name="newMatch" />{{ t('app.newMatch') }}</button>
            <button class="action action--quiet-light" @click="onlineOpen = true"><MenuIcon name="online" />{{ t('online.open') }}</button>
          </template>
          <button v-if="canPause" class="action action--quiet-light" @click="pause"><MenuIcon name="pause" />{{ t('online.pause') }}</button>
        </div>
        <div v-if="account.enabled" class="topbar__group">
          <button class="action action--quiet-light" @click="friendsOpen = true">
            <MenuIcon name="friends" /><span v-if="onlineFriends" class="topbar__online" aria-hidden="true" />{{ friendsLabel }}
            <span v-if="incomingRequests" class="topbar__badge" :aria-label="t('friends.requestsWaiting', { n: incomingRequests })">{{ incomingRequests }}</span>
          </button>
          <button v-if="account.ready.value && !account.signedIn.value" class="action action--quiet-light" @click="account.signIn()"><MenuIcon name="signIn" />{{ t('account.signIn') }}</button>
          <button v-else-if="account.signedIn.value" class="action action--quiet-light" @click="openProfile()"><MenuIcon name="account" />{{ t('account.open') }}</button>
        </div>
        <div class="topbar__group">
          <button class="action action--quiet-light" @click="openSettings"><MenuIcon name="settings" />{{ t('app.settings') }}</button>
          <button class="action action--quiet-light" @click="rulesDialog = { tab: 'rules' }"><MenuIcon name="rules" />{{ t('app.howToPlay') }}</button>
          <button class="action action--quiet-light" @click="feedbackOpen = true"><MenuIcon name="feedback" />{{ t('feedback.open') }}</button>
          <button v-if="canInstall" class="action action--quiet-light" @click="installApp"><MenuIcon name="install" />{{ t('app.install') }}</button>
        </div>
      </div>
    </header>

    <Lobby
      v-if="snapshot?.phase === 'lobby'"
      :snapshot="snapshot"
      :is-host="isHost"
      :can-invite-friends="canInviteFriends"
      @configure="configureTable"
      @house-rules="tableHouseOpen = true"
      @start="online.start"
      @edit-profile="openProfile()"
      @open-player="(p: number) => (playerCard = p)"
      @invite-friends="friendsOpen = true"
      @remove="removePlayer"
      @leave="leaveTable"
    />
    <MatchScreen
      v-else-if="atTable"
      :key="`online:${snapshot!.code}`"
      :source="online.source"
      :openable="true"
      @explain="(id: string) => (rulesDialog = { tab: 'fans', focus: id })"
      @edit-profile="openProfile()"
      @open-player="(p: number) => (playerCard = p)"
    >
      <template #matchEnd>
        <div v-if="isHost" class="summary__choices">
          <button class="action action--primary summary__continue" autofocus @click="online.rematch(true)">{{ t('result.keepGoing') }}</button>
          <button class="action summary__continue" @click="online.rematch(false)">{{ t('result.newMatch') }}</button>
          <button class="action summary__continue" @click="online.restart">{{ t('online.backToLobby') }}</button>
        </div>
        <p v-if="online.rating.value" class="summary__rating">
          {{ t('rating.change', { before: online.rating.value.before, after: online.rating.value.after, change: signed(online.rating.value.after - online.rating.value.before) }) }}
        </p>
        <template v-if="!isHost">
          <p class="result__note">{{ t('online.waitingHostChoice', { name: hostName }) }}</p>
          <button class="action summary__continue" @click="leaveTable">{{ t('online.leaveMatch') }}</button>
        </template>
      </template>
    </MatchScreen>

    <MatchScreen
      v-else
      :source="solo"
      :openable="true"
      @explain="(id: string) => (rulesDialog = { tab: 'fans', focus: id })"
      @edit-profile="openProfile()"
      @open-player="(p: number) => (playerCard = p)"
    >
      <template #matchEnd>
        <label class="auto-level">
          <input v-model="autoLevel" type="checkbox" />
          <span>
            {{ t('autoLevel.label') }}
            <small v-if="nextLevelChange" :class="{ 'is-off': !autoLevel }">
              {{ t(nextLevelChange.to > nextLevelChange.from ? 'autoLevel.up' : 'autoLevel.down', { name: t('player.bot', { n: nextLevelChange.index + 1 }), from: nextLevelChange.from, to: nextLevelChange.to }) }}
            </small>
          </span>
        </label>
        <div class="summary__choices">
          <button class="action action--primary summary__continue" autofocus @click="keepGoing()">{{ t('result.keepGoing') }}</button>
          <button class="action summary__continue" @click="startNewMatch()">{{ t('result.newMatch') }}</button>
        </div>
      </template>
    </MatchScreen>

    <!-- Just restored after a server restart: play waits a moment for everyone to reconnect. -->
    <div v-if="atTable && link === 'up' && waitingFor" class="result" role="status" aria-labelledby="back-title">
      <div class="result__card pause">
        <h2 id="back-title">{{ t('link.backTitle') }}</h2>
        <p>{{ t('link.waitingFor', { names: listNames(waitingFor) }) }}</p>
      </div>
    </div>

    <!-- A break: everyone at the online table sees this until someone resumes. -->
    <div v-else-if="onBreak && link === 'up'" class="result" role="dialog" aria-modal="true" aria-labelledby="pause-title">
      <div class="result__card pause">
        <h2 id="pause-title">{{ t('pause.title') }}</h2>
        <template v-if="atTable">
          <p>{{ t('pause.by', { name: pausedBy ?? '' }) }}</p>
          <p class="result__note">{{ t('pause.hint') }}</p>
        </template>
        <p v-else class="result__note">{{ t('pause.solo') }}</p>
        <button class="action action--primary" autofocus @click="resume">{{ t('pause.resume') }}</button>
      </div>
    </div>

    <!-- Lost the connection to the online table: wait for it to come back, retry, or go solo. -->
    <div v-if="atTable && link !== 'up'" class="result" role="alertdialog" aria-modal="true" aria-labelledby="link-title" aria-describedby="link-body">
      <div class="result__card pause">
        <h2 id="link-title">{{ t(link === 'lost' ? 'link.lostTitle' : 'link.reconnectingTitle') }}</h2>
        <p id="link-body">{{ t(link === 'lost' ? 'link.lost' : 'link.reconnecting', { code: snapshot!.code }) }}</p>
        <p v-if="link === 'lost' && online.error.value" class="online__error" role="alert">
          {{ t(online.error.value === 'notFound' ? 'link.closed' : `online.error.${online.error.value}`) }}
        </p>
        <p class="result__note">{{ t('link.seatHint') }}</p>
        <div class="summary__choices">
          <button class="action action--primary" :disabled="link === 'reconnecting'" autofocus @click="online.reconnect">
            {{ link === 'reconnecting' ? t('online.connecting') : t('link.reconnect') }}
          </button>
          <button class="action" @click="playSolo">{{ t('link.solo') }}</button>
        </div>
      </div>
    </div>

    <!-- Whose voice memo is playing, at online tables. -->
    <p v-if="atTable && speakingName" class="talk-toast" role="status">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M4 9h3l4-3v12l-4-3H4z" fill="currentColor" />
        <path d="M15 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
      </svg>
      {{ t('talk.speaking', { name: speakingName }) }}
    </p>

    <RulesDialog v-if="rulesDialog" :tab="rulesDialog.tab" :focus="rulesDialog.focus" :config="shownConfig" @close="rulesDialog = null" />

    <Onboarding v-if="needsOnboarding" :invite="pendingRoom" @done="onboardingDone" />

    <HouseRulesDialog
      v-if="tableHouseOpen && snapshot"
      :key="`${snapshot.settings.rules}:${JSON.stringify(snapshot.settings.house)}`"
      :rules="snapshot.settings.rules"
      :initial="snapshot.settings.house"
      :read-only="!isHost"
      :offer-default="isHost"
      :note="houseFromNextHand || (isHost && snapshot.phase === 'playing') ? t('house.fromNextHand') : undefined"
      @save="saveTableHouse"
      @close="tableHouseOpen = false"
    />

    <HouseRulesDialog
      v-if="houseOpen"
      :key="preferredRules"
      :rules="preferredRules"
      :initial="preferredHouse[preferredRules]"
      :note="t('settings.defaults')"
      @save="saveHouse"
      @close="houseOpen = false"
    />

    <FeedbackDialog v-if="feedbackOpen" :capture="captureFeedback" @close="feedbackOpen = false" />

    <ProfilePage v-if="profileOpen" @save="profileSaved" @close="closeProfile" />

    <!-- Settings: a dialog on computers, a full-screen page on phones and tablets. -->
    <div
      v-if="settingsOpen"
      ref="settingsEl"
      class="result"
      :class="{ 'settings-page': settingsPage }"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
      tabindex="-1"
      @click.self="settingsPage || closeSettings()"
    >
      <div class="result__card settings">
        <div class="settings__bar">
          <button v-if="settingsPage" type="button" class="action" @click="closeSettings">← {{ t('profile.back') }}</button>
          <h2 id="settings-title">{{ t('app.settings') }}</h2>
        </div>
        <div class="settings__list">
          <label v-if="!atTable" class="select">
            <span>{{ t('app.rules') }}</span>
            <select :value="rules" :aria-label="t('app.rules')" @change="changeRules">
              <option v-for="r in RULE_OPTIONS" :key="r.id" :value="r.id" :disabled="!r.playable">
                {{ r.playable ? t(`rules.${r.id}`) : t('rules.comingSoon', { name: t(`rules.${r.id}`) }) }}
              </option>
            </select>
          </label>
          <div class="select">
            <span>{{ t('house.title') }}</span>
            <button type="button" class="action" @click="houseOpen = true; closeSettings()">
              {{ houseChanges === 0 ? t('house.standard') : t('house.changes', { n: houseChanges }) }} · {{ t('house.change') }}
            </button>
          </div>
          <label v-if="!atTable" class="select">
            <span>{{ t('app.bots') }}</span>
            <LevelSelect :level="sharedLevel" :label="t('level.all')" @change="(l) => (botLevels = botLevels.map(() => l))" />
          </label>
          <template v-if="!atTable">
            <label v-for="(level, i) in botLevels" :key="i" class="select settings__sub">
              <span>{{ t('player.bot', { n: i + 1 }) }}</span>
              <LevelSelect :level="level" :label="t('level.of', { name: t('player.bot', { n: i + 1 }) })" @change="(l) => (botLevels = withLevel(botLevels, i, l))" />
            </label>
            <label class="select toggle">
              <span class="toggle__label">{{ t('autoLevel.label') }}</span>
              <input v-model="autoLevel" class="toggle__input" type="checkbox" role="switch" />
            </label>
          </template>
          <button v-if="!atTable" type="button" class="linklike settings__help" @click="showDifficulty">{{ t('difficulty.explain') }}</button>
          <label v-if="!atTable" class="select">
            <span>{{ t('app.claimTimer') }}</span>
            <select v-model.number="claimSeconds" :aria-label="t('app.claimTimer')">
              <option v-for="s in CLAIM_TIMER_OPTIONS" :key="s" :value="s">{{ s === 0 ? t('timer.off') : t('timer.seconds', { n: s }) }}</option>
            </select>
          </label>
          <label class="select">
            <span>{{ t('app.textSize') }}</span>
            <select v-model="textSize" :aria-label="t('app.textSize')">
              <option v-for="s in TEXT_SIZE_OPTIONS" :key="s" :value="s">{{ t(`textSize.${s}`) }}</option>
            </select>
          </label>
          <label class="select">
            <span>{{ t('app.tileSize') }}</span>
            <select v-model.number="tileSize" :aria-label="t('app.tileSize')">
              <option v-for="s in TILE_SIZE_OPTIONS" :key="s" :value="s">{{ t(`tileSize.${s}`) }}</option>
            </select>
          </label>
          <label class="select toggle">
            <span class="toggle__label">
              <svg class="toggle__icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M9 11V5a2 2 0 0 1 4 0v6m0-2a2 2 0 0 1 4 0v4a7 7 0 0 1-7 7h-.5a6 6 0 0 1-5-2.7L3 15a2 2 0 0 1 3.3-2.2L9 15" />
              </svg>
              {{ t('app.oneTapDiscard') }}
            </span>
            <input v-model="oneTapDiscard" class="toggle__input" type="checkbox" role="switch" />
          </label>
          <label class="select toggle">
            <span class="toggle__label">
              <svg class="toggle__icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
                <template v-if="sound">
                  <path d="M16 9a4 4 0 0 1 0 6" />
                  <path d="M18.5 6.5a7.5 7.5 0 0 1 0 11" />
                </template>
                <path v-else d="M16 9l5 6M21 9l-5 6" />
              </svg>
              {{ t('app.sound') }}
            </span>
            <input v-model="sound" class="toggle__input" type="checkbox" role="switch" />
          </label>
          <label class="select toggle">
            <span class="toggle__label">
              <svg class="toggle__icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" :fill="voice ? 'currentColor' : 'none'" />
              </svg>
              {{ t('app.voice') }}
            </span>
            <input v-model="voice" class="toggle__input" type="checkbox" role="switch" />
          </label>
          <label v-if="atTable" class="select toggle">
            <span class="toggle__label">
              <svg class="toggle__icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 9h3l4-3v12l-4-3H4z" :fill="voiceChat ? 'currentColor' : 'none'" />
                <path v-if="voiceChat" d="M15 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />
                <path v-else d="M16 9l5 6M21 9l-5 6" />
              </svg>
              {{ t('app.voiceChat') }}
            </span>
            <input v-model="voiceChat" class="toggle__input" type="checkbox" role="switch" />
          </label>
          <!-- The host can switch chat for the whole table mid-match; in the lobby it is with the other table settings. -->
          <template v-if="isHost && snapshot?.phase === 'playing'">
            <p class="settings__group">{{ t('table.forEveryone') }}</p>
            <ChatSwitches :settings="snapshot.settings" @configure="online.configure" />
          </template>
          <template v-if="isZh">
            <p class="settings__group">{{ t('terms.title') }}</p>
            <TermsPicker v-model="terms" />
          </template>
          <div class="settings__more">
            <button class="action action--quiet-light" :aria-label="t('app.language')" @click="toggle"><MenuIcon name="language" />{{ t('app.switchLanguage') }}</button>
            <button class="action action--quiet-light" :disabled="updating" @click="loadLatest"><MenuIcon name="loadLatest" />{{ updating ? t('app.loadingLatest') : t('app.loadLatest') }}</button>
          </div>
        </div>
        <div v-if="!settingsPage" class="profile__buttons">
          <button type="button" class="action action--primary" @click="closeSettings">{{ t('app.done') }}</button>
        </div>
      </div>
    </div>
    <FriendsDialog v-if="friendsOpen" :table-code="snapshot?.code ?? null" @join="joinFriendTable" @play-with="playWithFriend" @close="friendsOpen = false" />

    <PlayerCard
      v-if="atTable && cardSlot && playerCard !== null"
      :name="online.playerNames.value[playerCard] ?? ''"
      :avatar="cardSlot.avatar"
      :user-id="cardSlot.userId"
      :bot="cardSlot.name === null"
      :can-remove="isHost && cardSlot.name !== null && playerCard !== snapshot?.you"
      :level="online.source.botLevels.value[playerCard]"
      :can-set-level="isHost"
      @level="(l) => setBotLevel(playerCard!, l)"
      @explain-levels="showDifficulty"
      @remove="removePlayer(playerCard)"
      @close="playerCard = null"
    />
    <PlayerCard
      v-else-if="!atTable && playerCard !== null"
      :name="t('player.bot', { n: playerCard })"
      :avatar="null"
      :user-id="null"
      :bot="true"
      :level="solo.botLevels.value[playerCard]"
      :can-set-level="true"
      @level="(l) => setBotLevel(playerCard!, l)"
      @explain-levels="showDifficulty"
      @close="playerCard = null"
    />

    <ToastStack />

    <OnlineDialog
      v-if="onlineOpen && !atTable"
      v-model:name="online.name.value"
      :busy="online.busy.value"
      :error="online.error.value"
      :initial-code="inviteCode"
      @host="hostTable"
      @join="joinTable"
      @close="onlineOpen = false"
    />

    <section v-if="!view && snapshot?.phase !== 'lobby'" class="result__card result__card--inline">
      <h2>{{ t('app.matchFinished') }}</h2>
      <button v-if="atTable" class="action action--primary" @click="onlineMatchDone">
        {{ isHost ? t('online.backToLobby') : t('online.leaveMatch') }}
      </button>
      <button v-else class="action action--primary" @click="startNewMatch()">{{ t('app.newMatch') }}</button>
    </section>
  </main>
</template>
