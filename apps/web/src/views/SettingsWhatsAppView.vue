<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { useWhatsAppRelayStore, type RelayConsent } from '@/stores/whatsappRelay'
import { useChatsStore } from '@/stores/chats'
import { chatName } from '@/components/chat/chatTexts'
import { shortDue } from '@/mail/format'
import AppIcon from '@/components/AppIcon.vue'
import ProviderMark from '@/components/ProviderMark.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import ConnectWhatsApp from '@/components/connect/ConnectWhatsApp.vue'
import {
  COPY_BODY,
  COPY_TITLE,
  GROUPS_WOULD_GO,
  LEFT_OUT_KEPT,
  MODE_NOTE,
  MOVED_TEXT,
  FAILURES,
  REMOVE_BODY,
  REMOVE_TITLE,
  carriedText,
  carryCountsText,
  notCarriedText,
  pauseText,
  deviceLabel,
  otherRelayText,
  serverRefusedText,
  switchText,
  importText,
  failureRow,
  linkedAge,
  linkStage,
  phoneNumber,
  relativeTime,
  statusWord,
} from '@/components/chat/whatsappTexts'

/**
 * Settings, WhatsApp (the SettingsWhatsApp board, with the plan's corrections): the connection's health, where the
 * chats live ("Only this Mac" or "All my devices", each switch confirmed first), what comes in, Notify me, and
 * Disconnect. In "All my devices" the Relaying Mac row names the Mac that relays, and another Mac offers "Use this Mac
 * instead". /settings/whatsapp/connect shows the connect dialog over it (`?mode=all` to take the relay over from a Mac
 * not connected yet), as /settings/accounts/new does for mail. The desktop app on macOS only; the router keeps everyone
 * else out.
 */
const wa = useWhatsAppRelayStore()
const chats = useChatsStore()
const route = useRoute()
const router = useRouter()

const connecting = computed(() => route.name === 'settings-whatsapp-connect')
const showLink = ref(false)
const confirmingDisconnect = ref(false)
const confirmingGroups = ref(false)
/** The place the user picked in "Where messages live", until they confirmed or cancelled the switch. */
const confirmingMode = ref<'local' | 'all' | null>(null)
/** In a confirmation that would remove the account's group chats (this Mac leaves groups out): keep groups on instead. */
const keepGroups = ref(false)
/** "Use this Mac instead" waits for a yes, because it would remove the account's group chats. */
const confirmingTakeover = ref(false)

const modeSelect = ref<HTMLSelectElement | null>(null)
const modeCancel = ref<HTMLButtonElement | null>(null)
const disconnectButton = ref<HTMLButtonElement | null>(null)
const disconnectCancel = ref<HTMLButtonElement | null>(null)
const disconnectYes = ref<HTMLButtonElement | null>(null)
const groupsSelect = ref<HTMLSelectElement | null>(null)
const groupsCancel = ref<HTMLButtonElement | null>(null)
const stayButton = ref<HTMLButtonElement | null>(null)
const cancelCarriedButton = ref<HTMLButtonElement | null>(null)
const tryAgainButton = ref<HTMLButtonElement | null>(null)
const relayAnywayButton = ref<HTMLButtonElement | null>(null)
const numberCancel = ref<HTMLButtonElement | null>(null)
const dismissButton = ref<HTMLButtonElement | null>(null)
/** What says how a task ended, for the focus to go to when the control that had it went (tabindex -1). */
const relayValue = ref<HTMLElement | null>(null)
const statusValue = ref<HTMLElement | null>(null)
const switchingLine = ref<HTMLElement | null>(null)
const messagesTitle = ref<HTMLElement | null>(null)
const notConnectedLine = ref<HTMLElement | null>(null)
/** The Take back in buttons by chat. */
const takeBackButtons = new Map<string, HTMLButtonElement>()

function keepTakeBack(jid: string, element: unknown): void {
  if (element instanceof HTMLButtonElement) {
    takeBackButtons.set(jid, element)
  } else {
    takeBackButtons.delete(jid)
  }
}

/**
 * The control on this page whose task runs now. It keeps the focus while the task runs, as the round's busy buttons do:
 * aria-disabled and aria-busy, and a press does nothing. Every other control that starts a task is off (disabled)
 * meanwhile, as all of them are while a task started elsewhere runs.
 */
const pressed = ref<string | null>(null)

/** Runs the task `control` starts; nothing while any task runs. */
async function pressOn<T>(control: string, task: () => Promise<T>): Promise<T | undefined> {
  if (wa.busy !== null || pressed.value !== null) {
    return undefined
  }
  pressed.value = control
  try {
    return await task()
  } finally {
    pressed.value = null
  }
}

/** 'true' while the task of `control` runs: its aria-disabled and aria-busy. */
function busyOn(control: string): 'true' | undefined {
  return pressed.value === control ? 'true' : undefined
}

/** Off while a task of another control runs. */
function offFor(control: string): boolean {
  return (wa.busy !== null || pressed.value !== null) && pressed.value !== control
}

/** While a chat is taken back in the other chats' buttons stay focusable (locked), for the focus to move to one of them. */
const takingBack = computed(() => pressed.value?.startsWith('take-back:') === true)

// A confirmation takes focus on its safe answer when it opens, and gives it back to what asked for it when it closes.
function focusAround(open: () => boolean, inside: () => HTMLElement | null, outside: () => HTMLElement | null): void {
  watch(open, async (isOpen) => {
    await nextTick()
    ;(isOpen ? inside() : outside())?.focus()
  })
}

/**
 * When a control that has the focus goes because its task is done (its notice, row or question goes with it), the focus
 * goes at once to what now says how it ended, never to the page. The watcher runs before the page updates, while the
 * control still has the focus.
 */
function handOver(shown: () => boolean, controls: () => (HTMLElement | null)[], next: () => HTMLElement | null): void {
  watch(shown, async (isShown, wasShown) => {
    if (isShown || !wasShown || !controls().some((control) => control !== null && control === document.activeElement)) {
      return
    }
    await nextTick()
    next()?.focus()
  })
}
focusAround(
  () => confirmingDisconnect.value,
  () => disconnectCancel.value,
  () => disconnectButton.value,
)
focusAround(
  () => confirmingGroups.value,
  () => groupsCancel.value,
  () => groupsSelect.value,
)
const takeoverButton = ref<HTMLButtonElement | null>(null)
const takeoverCancel = ref<HTMLButtonElement | null>(null)
// Closed after this Mac took the relay over, Use this Mac instead is gone: the Relaying Mac row says how it ended.
focusAround(
  () => confirmingTakeover.value,
  () => takeoverCancel.value,
  () => takeoverButton.value ?? relayValue.value,
)
focusAround(
  () => confirmingMode.value !== null,
  () => modeCancel.value,
  () => modeSelect.value,
)
/** For "last message 2 minutes ago" and "Linked 3 days ago"; moves once a minute. */
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | null = null

const device = computed(() => wa.config?.deviceName ?? wa.deviceName ?? 'this Mac')
const number = computed(() => (wa.identity?.number ? phoneNumber(wa.identity.number) : null))
const subtitle = computed(() => (number.value === null ? `On ${device.value}` : `${number.value}, on ${device.value}`))
/** Connected through the bridge of an earlier version: the phone links again. */
const moved = computed(() => wa.config?.moved === true)
const stage = computed(() => linkStage(wa.bridge))

/**
 * The pill next to the title, only while something needs the user (Starting, Not linked, Link again, a failure's word,
 * Stopped, Disconnecting): the normal state is said in the rows' plain text, with no pill.
 */
const pill = computed<{ text: string } | null>(() => {
  if (wa.busy === 'disconnect') {
    return { text: 'Disconnecting' }
  }
  const word = statusWord(wa.bridge, moved.value)
  return word.ok ? null : { text: word.text }
})

/** The "On this Mac" row: whether WhatsApp runs here, in plain words, with Try again when it stopped. */
const statusRow = computed<{ value: string; ok: boolean; detail: string | null; action: boolean }>(() => {
  const bridge = wa.bridge
  if (bridge.process === 'owned') {
    if (bridge.link === 'linked' && bridge.port !== null) {
      const last = wa.lastMessageAt === null ? 'no messages yet' : `last message ${relativeTime(wa.lastMessageAt, now.value)}`
      return { value: `Connected, ${last}`, ok: true, detail: null, action: false }
    }
    return { value: bridge.link === 'waiting_for_scan' || bridge.link === 'unlinked' ? 'Waiting for your phone' : 'Starting', ok: false, detail: null, action: false }
  }
  if (bridge.error !== null && bridge.error !== 'logged_out') {
    // The failure's own title and sentence; Try again only where starting again can help (not a missing part).
    const failure = failureRow(bridge.error)
    return { value: failure.title, ok: false, detail: failure.text, action: failure.retry }
  }
  if (bridge.restarting === true) {
    return { value: 'Starting again', ok: false, detail: null, action: false }
  }
  if (stage.value === 'idle' && !moved.value) {
    return { value: 'Stopped', ok: false, detail: null, action: true }
  }
  return { value: 'Not linked', ok: false, detail: null, action: false }
})

const linkRow = computed<{ value: string; ok: boolean; relink: boolean }>(() => {
  if (wa.linked) {
    return { value: linkedAge(wa.config?.linkedAt ?? null, now.value), ok: true, relink: false }
  }
  // Linking again goes through the connect dialog, with its risk step: no code shows here unasked.
  if (moved.value) {
    return { value: MOVED_TEXT, ok: false, relink: true }
  }
  if (wa.bridge.error === 'logged_out') {
    return { value: `${FAILURES.logged_out.title}. ${FAILURES.logged_out.text}`, ok: false, relink: true }
  }
  if (wa.bridge.process === 'stopped' && wa.bridge.link === 'unlinked') {
    return { value: 'Not linked. Nothing comes in or goes out.', ok: false, relink: true }
  }
  return { value: 'Not linked. Nothing comes in or goes out.', ok: false, relink: false }
})
/** The note on linking another phone, while linked. */
const linkPanel = computed(() => showLink.value && wa.linked)

const importView = computed(() =>
  importText(wa.importState, { messages: wa.progress?.stored ?? 0, chats: wa.progress?.chats ?? 0, stored: wa.chatCount, refused: wa.stuckRefused }),
)
/** Said in the live region: the import's stage, not its counts (they change every few seconds). */
const importAnnouncement = computed(() =>
  wa.importState === 'reading' ? 'Bringing in your recent chats.' : wa.importState === 'stuck' ? 'Bringing in your chats is stuck.' : wa.importState === 'done' ? 'Your recent chats are in.' : '',
)

/** The import date the config keeps, in the app's date format. */
const importSince = computed(() => (wa.config === null ? '' : shortDue(wa.config.importSince)))
const disconnecting = computed(() => wa.busy === 'disconnect')

/** "All my devices" on this Mac. */
const allDevices = computed(() => wa.config?.mode === 'all')
/** This Mac reads its WhatsApp messages in: "Only this Mac", or it relays the server's account. */
const readsHere = computed(() => !allDevices.value || wa.relaysHere)
/** The Relaying Mac row: this Mac, or the one that relays (with "Use this Mac instead"), or none yet. */
const relayRow = computed<{ value: string; ok: boolean; takeOver: 'relay' | 'switch' | null; detail: string | null }>(() => {
  const here = `${device.value}, this Mac`
  if (!allDevices.value) {
    // A server account relayed by another Mac: this Mac keeps its own chats; it can relay for every device instead.
    return wa.otherRelay === null
      ? { value: here, ok: true, takeOver: null, detail: null }
      : { value: here, ok: true, takeOver: 'switch', detail: `Your other devices show WhatsApp through ${otherRelayText(wa.otherRelay, now.value)}.` }
  }
  if (wa.relaysHere) {
    return { value: here, ok: true, takeOver: null, detail: null }
  }
  if (wa.otherRelay !== null) {
    return { value: otherRelayText(wa.otherRelay, now.value), ok: wa.otherRelay.online, takeOver: 'relay', detail: null }
  }
  return { value: `${device.value}, this Mac, waiting for your Tresso server`, ok: false, takeOver: null, detail: null }
})
const switching = computed(() => (wa.modeSwitch === null ? null : switchText(wa.modeSwitch.to, wa.modeSwitch.to === 'local' && wa.modeSwitch.removed)))
const refusedLine = computed(() => (allDevices.value ? serverRefusedText(wa.serverRefused) : null))
const carriedLine = computed(() => carriedText(wa.carried.length))
const countsLine = computed(() => carryCountsText(wa.carryCounts))
const failingLine = computed(() =>
  wa.relayPauseMs !== null ? pauseText(wa.relayPauseMs) : 'Reading WhatsApp messages failed just now. Tresso tries again in a moment.',
)
const modeValue = computed(() => wa.config?.mode ?? 'local')

/**
 * The controls of Messages keep their focus while their own change runs, as the settings pages' controls do while a
 * save runs: locked (aria-disabled, a pick or a press is refused), with why in their description: "Your changes are
 * being saved.", or for the place, while the switch is still under way after its save, the line that says so. While
 * something else runs they are off (disabled), as the focus is on that other control. "Chats to bring in" is off while
 * another Mac relays too: its note says so.
 */
const SAVING_ID = 'wa-saving'
const placeLocked = computed(() => wa.busy === 'mode' || (wa.busy === null && wa.modeSwitch !== null))
const placeDescribedBy = computed(() => (placeLocked.value ? `wa-place-note ${wa.busy === 'mode' ? SAVING_ID : 'wa-switching'}` : 'wa-place-note'))
const groupsLocked = computed(() => wa.busy === 'groups')
const notifyLocked = computed(() => wa.busy === 'notify')
/**
 * What a control of Messages is saving, while the store saves it: the control shows it meanwhile (a re-render would
 * otherwise put the saved value back while the focus is on it), and the saved value once the store is done, also after
 * a failure, which the page says.
 */
const placeWanted = ref<'local' | 'all' | null>(null)
const groupsWanted = ref<'all' | 'direct' | null>(null)
const notifyWanted = ref<boolean | null>(null)

/** In the confirmation of the switch to "All my devices": the replies not sent here, which are not carried over. */
const notCarriedLine = ref<string | null>(null)

async function askMode(value: 'local' | 'all'): Promise<void> {
  keepGroups.value = false
  confirmingMode.value = value
  notCarriedLine.value = value === 'all' ? notCarriedText(await wa.notCarried()) : null
}

function onMode(event: Event): void {
  const select = event.target as HTMLSelectElement
  const value = select.value === 'all' ? 'all' : 'local'
  // The switch is asked first: the select shows the saved place until then (while it saves, the place being saved), and
  // takes no pick while it is locked.
  select.value = placeWanted.value ?? modeValue.value
  if (value !== modeValue.value && !placeLocked.value) {
    void askMode(value)
  }
}

/** Switches the place, shown in the select while it saves. True when it switched. */
async function savePlace(to: 'local' | 'all', consent: RelayConsent): Promise<boolean> {
  placeWanted.value = to
  try {
    return await wa.switchMode(to, consent)
  } finally {
    placeWanted.value = null
  }
}

/** The answer Copy or Remove: the yes to copying is passed on, the store refuses "All my devices" without it. */
async function switchMode(): Promise<void> {
  const to = confirmingMode.value
  if (to !== null && (await pressOn('place-yes', () => savePlace(to, { copy: to === 'all', keepGroups: keepGroups.value })))) {
    confirmingMode.value = null
  }
}

/** "Use this Mac instead": in "All my devices" this Mac takes the relay over; in "Only this Mac" it switches (asked first). */
function takeOver(kind: 'relay' | 'switch'): void {
  if (wa.busy !== null || pressed.value !== null) {
    return
  }
  if (kind === 'relay') {
    if (wa.groupsWouldGo) {
      keepGroups.value = false
      confirmingTakeover.value = true
    } else {
      void pressOn('take-over', () => wa.useThisMac())
    }
  } else {
    void askMode('all')
  }
}

async function confirmTakeover(): Promise<void> {
  if (await pressOn('take-over-yes', () => wa.useThisMac({ keepGroups: keepGroups.value }))) {
    confirmingTakeover.value = false
  }
}

/** The question about an unknown WhatsApp number was answered yes: the step it stopped is done again with that yes. */
async function relayAnyway(): Promise<void> {
  const task = wa.askNumber
  if (task === 'take-over') {
    // As a press of Use this Mac instead: it is busy ("Taking over…") with the focus while this Mac takes over. Done, the
    // question about group chats it may have come from is answered too, and closes.
    if (await pressOn('take-over', () => wa.useThisMac({ number: true, keepGroups: keepGroups.value }))) {
      confirmingTakeover.value = false
    }
  } else if (task === 'mode') {
    if (await pressOn('relay-anyway', () => savePlace('all', { copy: true, number: true, keepGroups: keepGroups.value }))) {
      confirmingMode.value = null
    }
  }
}

/** The question about an unknown number was answered no: nothing is done again. */
function keepNumber(): void {
  wa.error = null
  wa.askNumber = null
}

/** In "All my devices" the server's account says what comes in and Notify me, for every device; else this Mac's config. */
const includeGroupsShown = computed(() => (allDevices.value && wa.serverAccount !== null ? wa.serverAccount.includeGroups : wa.config?.includeGroups !== false))
const notifyShown = computed(() => (allDevices.value && wa.serverAccount !== null ? wa.serverAccount.notify : wa.config?.notify === true))
const groupsValue = computed(() => (includeGroupsShown.value ? 'all' : 'direct'))

function onGroups(event: Event): void {
  const select = event.target as HTMLSelectElement
  if (groupsLocked.value) {
    // Locked while its own change is saved: the pick is put back to what is being saved.
    select.value = groupsWanted.value ?? groupsValue.value
    return
  }
  if (select.value === 'direct') {
    // Removing copied group chats is asked first; the select shows the saved value until then.
    select.value = groupsValue.value
    confirmingGroups.value = true
  } else {
    void saveGroups('all')
  }
}

/** Saves which chats come in, shown in the select while it saves. True when it was saved. */
async function saveGroups(value: 'all' | 'direct'): Promise<boolean> {
  groupsWanted.value = value
  try {
    return await wa.setIncludeGroups(value === 'all')
  } finally {
    groupsWanted.value = null
  }
}

async function removeGroups(): Promise<void> {
  if (await pressOn('groups-yes', () => saveGroups('direct'))) {
    confirmingGroups.value = false
  }
}

async function disconnect(): Promise<void> {
  if (await pressOn('disconnect-yes', () => wa.disconnect())) {
    confirmingDisconnect.value = false
  }
}

function stayLocal(): Promise<boolean | undefined> {
  return pressOn('stay-local', () => wa.stayLocal())
}

function cancelCarried(): Promise<boolean | undefined> {
  return pressOn('cancel-carried', () => wa.cancelCarried())
}

function tryAgain(): Promise<boolean | undefined> {
  return pressOn('try-again', () => wa.start())
}

function takeBackIn(jid: string): Promise<boolean | undefined> {
  return pressOn(`take-back:${jid}`, () => chats.takeBackIn(jid))
}

/**
 * The connect dialog leaves: its flow ends (the store's cancel), and with it the words of a question about an unknown
 * number it left open (the flow's error). That question is closed too: nothing was done again, and no question shows
 * without its title. A change of the place it stopped can be asked again from Messages.
 */
async function leaveConnect(): Promise<void> {
  await wa.cancel()
  if (wa.askNumber !== null && wa.error === null) {
    wa.askNumber = null
  }
}

async function closeConnect(): Promise<void> {
  await leaveConnect()
  await router.push({ name: 'settings-whatsapp' })
}

/** Done after connecting: the chats are what the user came for. */
async function connectDone(): Promise<void> {
  await leaveConnect()
  await router.push({ name: wa.connected ? 'whatsapp' : 'settings-whatsapp' })
}

/**
 * The chats the user left out, by JID: as the copy names them, else by number (a chat whose row went). In "All my
 * devices" the server's rows say which (also those left out on another device).
 */
const leftOutRows = computed(() =>
  allDevices.value
    ? [
        ...chats.leftOut.map((chat) => ({ jid: chat.jid, name: chatName(chat) })),
        // Left out on this Mac before the server had a chat for them: still kept from the server.
        ...chats.leftOutHere.map((jid) => ({ jid, name: chatName({ name: null, jid, kind: jid.endsWith('@g.us') ? 'group' : 'direct' }) })),
      ]
    : (wa.config?.leftOut ?? []).map((jid) => {
        const stored = chats.leftOut.find((chat) => chat.jid === jid)
        return { jid, name: chatName(stored ?? { name: null, jid, kind: jid.endsWith('@g.us') ? 'group' : 'direct' }) }
      }),
)

// Where the focus goes when the control that had it went with what its task changed.
// Stay on Only this Mac: the switch is undone, and the place says so.
handOver(
  () => wa.switchFailing && wa.modeSwitch?.to === 'all',
  () => [stayButton.value],
  () => modeSelect.value,
)
// Cancel them: the switch the replies belonged to, else the row of the Mac that relays.
handOver(
  () => Boolean(carriedLine.value),
  () => [cancelCarriedButton.value],
  () => switchingLine.value ?? relayValue.value,
)
// Use this Mac instead: this Mac relays now, as its row says.
handOver(
  () => relayRow.value.takeOver !== null,
  () => [takeoverButton.value],
  () => relayValue.value,
)
// Try again: WhatsApp starts on this Mac, as its row says.
handOver(
  () => statusRow.value.action,
  () => [tryAgainButton.value],
  () => statusValue.value,
)
// Disconnect: the page says Not connected.
handOver(
  () => wa.connected,
  () => [disconnectYes.value],
  () => notConnectedLine.value,
)
/** The step the number question stopped, for the focus to go where that step shows once the question goes. */
const numberStep = ref<string | null>(null)
watch(
  () => wa.askNumber,
  (task) => {
    if (task !== null) {
      numberStep.value = task
    }
  },
  { immediate: true },
)
// The number question opens (a take-over or a change of the place stopped at an unknown number): the focus goes to its
// safe answer, as every question's does.
watch(
  () => Boolean(wa.askNumber) && !connecting.value,
  async (open) => {
    if (open) {
      await nextTick()
      numberCancel.value?.focus()
    }
  },
)
// The number question goes when it is answered (Relay from this Mac starts the step again at once): the place, or Use
// this Mac instead (busy while this Mac takes over, else the Mac that relays), says how it goes on; after No the step's
// own control is there again.
handOver(
  () => Boolean(wa.askNumber) && !connecting.value,
  () => [relayAnywayButton.value, numberCancel.value],
  () => (numberStep.value === 'mode' ? modeSelect.value : takeoverButton.value !== null && !takeoverButton.value.disabled ? takeoverButton.value : relayValue.value),
)
// Dismiss: the line goes, and the switch it was about, else the row of the Mac that relays, has the focus.
handOver(
  () => Boolean(countsLine.value),
  () => [dismissButton.value],
  () => switchingLine.value ?? relayValue.value,
)
// A chat taken back in leaves the list: the next chat's button, else the one before, else the Messages above the list.
watch(
  () => leftOutRows.value.map((row) => row.jid),
  async (now, before) => {
    const focused = before.find((jid) => takeBackButtons.get(jid) === document.activeElement)
    if (focused === undefined || now.includes(focused)) {
      return
    }
    const at = before.indexOf(focused)
    const target = [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((jid) => now.includes(jid))
    await nextTick()
    ;((target === undefined ? null : takeBackButtons.get(target)) ?? messagesTitle.value)?.focus()
  },
)

/** Notify me, shown as just switched while it saves: the switch moves at once, as the checkbox it replaced did. */
async function setNotify(on: boolean): Promise<void> {
  notifyWanted.value = on
  try {
    await wa.setNotify(on)
  } finally {
    notifyWanted.value = null
  }
}

onMounted(() => {
  clock = setInterval(() => (now.value = Date.now()), 60_000)
})
onBeforeUnmount(() => {
  if (clock !== null) clearInterval(clock)
})
</script>

<template>
  <section class="whatsapp">
    <p v-if="!wa.configLoaded" class="state" role="status">Loading WhatsApp…</p>

    <template v-else-if="!wa.connected">
      <header class="header">
        <RouterLink :to="{ name: 'settings-accounts' }" class="back" aria-label="Back to accounts"><AppIcon name="back" :size="18" /></RouterLink>
        <ProviderMark kind="whatsapp" :size="40" />
        <div class="who">
          <h2>WhatsApp</h2>
          <span ref="notConnectedLine" class="line" tabindex="-1">Not connected</span>
        </div>
      </header>
      <p v-if="wa.notice" class="notice" role="status">{{ wa.notice }}</p>
      <div v-if="wa.otherRelay !== null" class="panel">
        <p>
          Your WhatsApp chats are on your Tresso server, relayed by {{ deviceLabel(wa.otherRelay.name) }}. Connect WhatsApp on this Mac to relay them from here instead; the other Mac then
          stops.
        </p>
        <div>
          <RouterLink :to="{ name: 'settings-whatsapp-connect', query: { mode: 'all' } }" class="button button-primary">Use this Mac instead</RouterLink>
        </div>
      </div>
      <div v-else class="panel">
        <p>Read and answer your WhatsApp chats next to your mail, on this Mac. Your phone stays the WhatsApp account, and the chats stay on this Mac unless you choose to copy them to your Tresso server.</p>
        <div>
          <RouterLink :to="{ name: 'settings-whatsapp-connect' }" class="button button-primary">Connect WhatsApp</RouterLink>
        </div>
      </div>
    </template>

    <template v-else>
      <header class="header">
        <RouterLink :to="{ name: 'settings-accounts' }" class="back" aria-label="Back to accounts"><AppIcon name="back" :size="18" /></RouterLink>
        <ProviderMark kind="whatsapp" :size="40" />
        <div class="who">
          <h2>WhatsApp</h2>
          <span class="line">{{ subtitle }}</span>
        </div>
        <span v-if="pill" class="pill">{{ pill.text }}</span>
      </header>

      <p class="visually-hidden" role="status">{{ readsHere ? importAnnouncement : '' }}</p>
      <p v-if="switching" id="wa-switching" ref="switchingLine" class="import" role="status" tabindex="-1">{{ switching }}</p>
      <div v-if="readsHere && (wa.importState === 'reading' || wa.importState === 'stuck')" class="import" :class="{ stuck: wa.importState === 'stuck' }">
        <strong>{{ wa.importState === 'stuck' ? 'Bringing in your chats is stuck.' : `Bringing in your chats since ${importSince}.` }}</strong>
        <span v-if="importView.detail">{{ importView.detail }}</span>
      </div>
      <p v-else-if="readsHere && wa.relayFailing !== null" class="import-failing">{{ failingLine }}</p>
      <div v-if="wa.switchFailing && wa.modeSwitch?.to === 'all'" class="import stuck">
        <span>Your Tresso server did not take the switch yet; Tresso keeps trying.</span>
        <div class="actions">
          <button
            ref="stayButton"
            type="button"
            class="button button-quiet outline"
            :disabled="offFor('stay-local')"
            :aria-disabled="busyOn('stay-local')"
            :aria-busy="busyOn('stay-local')"
            @click="stayLocal"
          >
            Stay on Only this Mac
          </button>
        </div>
      </div>
      <p v-if="refusedLine" class="import-failing">{{ refusedLine }}</p>
      <div v-if="carriedLine" class="waiting">
        <span>{{ carriedLine }}</span>
        <button
          ref="cancelCarriedButton"
          type="button"
          class="button button-quiet outline"
          :disabled="offFor('cancel-carried')"
          :aria-disabled="busyOn('cancel-carried')"
          :aria-busy="busyOn('cancel-carried')"
          @click="cancelCarried"
        >
          Cancel them
        </button>
      </div>
      <div v-if="countsLine" class="waiting">
        <span>{{ countsLine }}</span>
        <button ref="dismissButton" type="button" class="button button-quiet outline" @click="wa.dismissCarryCounts()">Dismiss</button>
      </div>

      <section class="panel rows" aria-label="Connection">
        <div class="row">
          <span class="label">Relaying Mac</span>
          <span ref="relayValue" class="value" dir="auto" tabindex="-1"><span class="dot" :class="{ ok: relayRow.ok }" aria-hidden="true" />{{ relayRow.value }}</span>
          <button
            v-if="relayRow.takeOver"
            ref="takeoverButton"
            type="button"
            class="button button-quiet outline"
            :disabled="offFor('take-over') || wa.modeSwitch !== null"
            :aria-disabled="busyOn('take-over')"
            :aria-busy="busyOn('take-over')"
            @click="takeOver(relayRow.takeOver)"
          >
            {{ wa.busy === 'take-over' ? 'Taking over…' : 'Use this Mac instead' }}
          </button>
          <span v-if="relayRow.detail" class="detail" dir="auto">{{ relayRow.detail }}</span>
          <div v-if="confirmingTakeover" class="confirm" role="alertdialog" aria-labelledby="wa-takeover-title">
            <p id="wa-takeover-title"><strong>{{ GROUPS_WOULD_GO }}</strong></p>
            <label class="keep-groups"><input v-model="keepGroups" type="checkbox" /> Keep group chats on instead</label>
            <div class="actions">
              <button
                type="button"
                class="button button-primary"
                :disabled="offFor('take-over-yes')"
                :aria-disabled="busyOn('take-over-yes')"
                :aria-busy="busyOn('take-over-yes')"
                @click="confirmTakeover"
              >
                Use this Mac
              </button>
              <button ref="takeoverCancel" type="button" class="button button-quiet" :disabled="wa.busy !== null" @click="confirmingTakeover = false">Cancel</button>
            </div>
          </div>
        </div>
        <div class="row">
          <span class="label">On this Mac</span>
          <span ref="statusValue" class="value" tabindex="-1"><span class="dot" :class="{ ok: statusRow.ok }" aria-hidden="true" />{{ statusRow.value }}</span>
          <button
            v-if="statusRow.action"
            ref="tryAgainButton"
            type="button"
            class="button button-quiet outline"
            :disabled="offFor('try-again')"
            :aria-disabled="busyOn('try-again')"
            :aria-busy="busyOn('try-again')"
            @click="tryAgain"
          >
            Try again
          </button>
          <span v-if="statusRow.detail" class="detail">{{ statusRow.detail }}</span>
        </div>
        <div class="row">
          <span class="label">Linked to phone</span>
          <span class="value"><span class="dot" :class="{ ok: linkRow.ok }" aria-hidden="true" />{{ linkRow.value }}</span>
          <RouterLink v-if="linkRow.relink" :to="{ name: 'settings-whatsapp-connect' }" class="button button-quiet outline">Link again</RouterLink>
          <button v-else-if="wa.linked" type="button" class="button button-quiet outline" :aria-expanded="linkPanel" aria-controls="wa-link" @click="showLink = !showLink">Show how to link</button>
          <div v-if="linkPanel" id="wa-link" class="detail link">
            <p>Linked. To link another phone, disconnect WhatsApp here, then connect it again with the other phone.</p>
          </div>
        </div>
      </section>

      <section class="panel options" aria-labelledby="wa-messages">
        <h3 id="wa-messages" ref="messagesTitle" tabindex="-1">Messages</h3>
        <!-- Why a control here takes no change while its own change is saved: read with it. -->
        <span :id="SAVING_ID" hidden>Your changes are being saved.</span>
        <div class="option">
          <span class="option-text">
            <label for="wa-place" class="option-label">Where messages live</label>
            <span id="wa-place-note" class="option-note">{{ MODE_NOTE }}</span>
          </span>
          <select
            id="wa-place"
            ref="modeSelect"
            :aria-describedby="placeDescribedBy"
            :aria-disabled="placeLocked ? 'true' : undefined"
            :value="placeWanted ?? modeValue"
            :disabled="wa.busy !== null && wa.busy !== 'mode'"
            @change="onMode"
          >
            <option value="local">Only this Mac</option>
            <option value="all">All my devices</option>
          </select>
        </div>
        <div v-if="confirmingMode" class="confirm" role="alertdialog" aria-labelledby="wa-mode-title" aria-describedby="wa-mode-body">
          <p id="wa-mode-title"><strong>{{ confirmingMode === 'all' ? COPY_TITLE : REMOVE_TITLE }}</strong></p>
          <p id="wa-mode-body">{{ confirmingMode === 'all' ? `${COPY_BODY} ${LEFT_OUT_KEPT}` : REMOVE_BODY }}</p>
          <p v-if="confirmingMode === 'all' && notCarriedLine">{{ notCarriedLine }}</p>
          <template v-if="confirmingMode === 'all' && wa.groupsWouldGo">
            <p>{{ GROUPS_WOULD_GO }}</p>
            <label class="keep-groups"><input v-model="keepGroups" type="checkbox" /> Keep group chats on instead</label>
          </template>
          <div class="actions">
            <button
              type="button"
              :class="confirmingMode === 'all' ? 'button button-primary' : 'button button-danger'"
              :disabled="offFor('place-yes')"
              :aria-disabled="busyOn('place-yes')"
              :aria-busy="busyOn('place-yes')"
              @click="switchMode"
            >
              {{ wa.busy === 'mode' ? (confirmingMode === 'all' ? 'Copying…' : 'Removing…') : confirmingMode === 'all' ? 'Copy' : 'Remove' }}
            </button>
            <button ref="modeCancel" type="button" class="button button-quiet" :disabled="wa.busy === 'mode'" @click="confirmingMode = null">Cancel</button>
          </div>
        </div>
        <div class="option">
          <span class="option-text">
            <label for="wa-groups" class="option-label">Chats to bring in</label>
            <span id="wa-groups-note" class="option-note">
              Group chats can be busy. Leave chats out one by one from the chat itself.<template v-if="!readsHere"> Change this on the Mac that relays WhatsApp.</template>
            </span>
          </span>
          <select
            id="wa-groups"
            ref="groupsSelect"
            :aria-describedby="groupsLocked ? `wa-groups-note ${SAVING_ID}` : 'wa-groups-note'"
            :aria-disabled="groupsLocked ? 'true' : undefined"
            :value="groupsWanted ?? groupsValue"
            :disabled="(wa.busy !== null && wa.busy !== 'groups') || !readsHere"
            @change="onGroups"
          >
            <option value="all">Direct chats and groups</option>
            <option value="direct">Direct chats only</option>
          </select>
        </div>
        <div v-if="confirmingGroups" class="confirm" role="alertdialog" aria-labelledby="wa-groups-title" aria-describedby="wa-groups-body">
          <p id="wa-groups-title"><strong>Remove the group chats Tresso copied?</strong></p>
          <p id="wa-groups-body">
            {{
              allDevices
                ? 'They go from your Tresso server and from every device. WhatsApp keeps them, and turning groups on again brings them back.'
                : 'They go from Tresso on this Mac. WhatsApp keeps them, and turning groups on again brings them back.'
            }}
          </p>
          <div class="actions">
            <button
              type="button"
              class="button button-danger"
              :disabled="offFor('groups-yes')"
              :aria-disabled="busyOn('groups-yes')"
              :aria-busy="busyOn('groups-yes')"
              @click="removeGroups"
            >
              Remove
            </button>
            <button ref="groupsCancel" type="button" class="button button-quiet" @click="confirmingGroups = false">Cancel</button>
          </div>
        </div>
        <div class="option">
          <span class="option-text">
            <label id="wa-notify-label" for="wa-notify" class="option-label">Notify me</label>
            <span id="wa-notify-note" class="option-note">
              Desktop notifications for new WhatsApp messages on this Mac.<template v-if="allDevices"> Your Tresso server keeps this setting for your other devices too.</template>
            </span>
          </span>
          <ToggleSwitch
            id="wa-notify"
            :model-value="notifyWanted ?? notifyShown"
            labelledby="wa-notify-label"
            :describedby="notifyLocked ? `wa-notify-note ${SAVING_ID}` : 'wa-notify-note'"
            :locked="notifyLocked"
            :disabled="wa.busy !== null && !notifyLocked"
            @update:model-value="setNotify"
          />
        </div>
      </section>

      <section v-if="leftOutRows.length > 0" class="panel left-out" aria-labelledby="wa-left-out">
        <h3 id="wa-left-out">Chats left out</h3>
        <p class="option-note">
          Tresso does not read these chats; WhatsApp keeps them. Taking one back in reads this Mac's WhatsApp messages again: its messages come back as read, also those that came while it was
          left out, and new ones arrive as usual.<template v-if="allDevices"> {{ LEFT_OUT_KEPT }}</template><template v-if="!readsHere"> Take chats back in on the Mac that relays WhatsApp.</template>
        </p>
        <ul class="left-list">
          <li v-for="row in leftOutRows" :key="row.jid" class="left-row">
            <span class="left-name" dir="auto">{{ row.name }}</span>
            <button
              :ref="(element) => keepTakeBack(row.jid, element)"
              type="button"
              class="button button-quiet outline"
              :aria-label="`Take back in ${row.name}`"
              :disabled="(offFor(`take-back:${row.jid}`) && !takingBack) || !readsHere"
              :aria-disabled="takingBack ? 'true' : undefined"
              :aria-busy="busyOn(`take-back:${row.jid}`)"
              @click="takeBackIn(row.jid)"
            >
              Take back in
            </button>
          </li>
        </ul>
      </section>

      <section class="panel disconnect" aria-label="Disconnect">
        <p>
          {{
            allDevices
              ? 'Disconnecting removes your WhatsApp chats from your Tresso server and from every device, unlinks this Mac from your phone and removes everything Tresso keeps of WhatsApp on this Mac. WhatsApp on your phone keeps everything.'
              : 'Disconnecting removes the WhatsApp chats Tresso copied, unlinks this Mac from your phone and removes everything Tresso keeps of WhatsApp on this Mac. WhatsApp on your phone keeps everything.'
          }}
        </p>
        <button ref="disconnectButton" type="button" class="button button-danger" :disabled="wa.busy !== null" @click="confirmingDisconnect = true">Disconnect WhatsApp</button>
        <div v-if="confirmingDisconnect" class="confirm" role="alertdialog" aria-labelledby="wa-disconnect-title" aria-describedby="wa-disconnect-body">
          <p id="wa-disconnect-title"><strong>Disconnect WhatsApp?</strong></p>
          <p v-if="allDevices" id="wa-disconnect-body">
            Tresso deletes your WhatsApp chats from your Tresso server, so web, mobile and your other Macs stop showing them, with the replies still waiting there, unlinks this Mac from your
            phone, so it leaves Linked devices there, and removes WhatsApp from this Mac.
          </p>
          <p v-else id="wa-disconnect-body">
            Tresso unlinks this Mac from your phone, so it leaves Linked devices there, and removes WhatsApp from this Mac: the chats it copied and the messages it kept.
          </p>
          <div class="actions">
            <button
              ref="disconnectYes"
              type="button"
              class="button button-danger"
              :disabled="offFor('disconnect-yes')"
              :aria-disabled="busyOn('disconnect-yes')"
              :aria-busy="busyOn('disconnect-yes')"
              @click="disconnect"
            >
              {{ disconnecting ? 'Disconnecting…' : 'Disconnect' }}
            </button>
            <button ref="disconnectCancel" type="button" class="button button-quiet" :disabled="disconnecting" @click="confirmingDisconnect = false">Cancel</button>
          </div>
          <p class="waiting" role="status">{{ disconnecting ? 'Disconnecting… A reply being sent goes out first; this can take up to two minutes.' : '' }}</p>
        </div>
      </section>
    </template>

    <div v-if="wa.askNumber && !connecting" class="confirm" role="alertdialog" aria-labelledby="wa-number-title">
      <p id="wa-number-title"><strong>{{ wa.error }}</strong></p>
      <div class="actions">
        <button ref="relayAnywayButton" type="button" class="button button-danger" :disabled="wa.busy !== null" @click="relayAnyway">Relay from this Mac</button>
        <button ref="numberCancel" type="button" class="button button-quiet" :disabled="wa.busy !== null" @click="keepNumber">Cancel</button>
      </div>
    </div>
    <p v-else-if="wa.error && !connecting" class="form-error" role="alert">{{ wa.error }}</p>

    <ConnectWhatsApp v-if="connecting && wa.configLoaded" :mode="route.query.mode === 'all' ? 'all' : 'local'" @close="closeConnect" @done="connectDone" />
  </section>
</template>

<style scoped>
.whatsapp {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.state {
  margin: 0;
  color: var(--ink-2);
}
.header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.back {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-control);
  color: var(--ink-2);
}
.who {
  display: flex;
  flex: 1 1 260px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
h2 {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
}
.line {
  color: var(--ink-2);
  font-size: 14px;
  overflow-wrap: anywhere;
}
.pill {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--delegate-soft);
  color: var(--delegate);
  font-size: 12px;
  font-weight: 600;
}
/* On the settings surface (--stage) a panel is paper with a hairline edge, as the Accounts page's card. */
.panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border-radius: var(--radius-panel);
  background: var(--paper);
  box-shadow: inset 0 0 0 1px var(--line);
}
.panel p {
  margin: 0;
}
.import {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border-radius: var(--radius-card);
  background: var(--know-soft);
}
.import.stuck {
  background: var(--delegate-soft);
}
.waiting {
  margin: 0;
  color: var(--ink-2);
}
.import-failing {
  margin: 0;
  color: var(--delegate);
}
.notice {
  margin: 0;
  padding: 12px 14px;
  border-radius: var(--radius-card);
  background: var(--delegate-soft);
}
.rows {
  gap: 0;
  padding: 4px 18px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
  padding: 12px 0;
}
.row + .row {
  border-top: 1px solid var(--line);
}
.label {
  flex: 0 0 180px;
  font-weight: 600;
}
.value {
  display: flex;
  flex: 1 1 240px;
  align-items: center;
  gap: 8px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.dot {
  flex-shrink: 0;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--delegate);
}
.dot.ok {
  background: var(--know);
}
.button.outline {
  border: 1px solid var(--line-strong);
  color: var(--ink);
}
/*
 * A button whose own task runs (or a Take back in while another chat is taken back in): busy and locked, so it keeps the
 * focus, at the one dim value of an unavailable control, without a hover or a press of its own.
 */
.button[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.button[aria-disabled='true']:active {
  transform: none;
}
.button-primary[aria-disabled='true']:hover {
  background: var(--ink);
}
.button-quiet[aria-disabled='true']:hover {
  background: transparent;
}
/* A line the focus goes to when the control that had it went: read, not pressed, so no ring of its own. */
.value:focus,
.line:focus,
.import:focus,
h3:focus {
  outline: none;
}
.detail {
  flex: 1 1 100%;
  color: var(--ink-2);
  font-size: 13px;
  line-height: 19px;
}
.detail.link p {
  margin: 0;
}
h3 {
  margin: 0;
  font-size: 16px;
}
.option {
  display: flex;
  align-items: flex-start;
  gap: 16px;
}
.option-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 3px;
}
.option-label {
  font-weight: 600;
}
.option-note {
  color: var(--ink-2);
  font-size: 13px;
  line-height: 19px;
}
select {
  flex-shrink: 0;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  background: var(--paper);
  color: var(--ink);
  font: 400 14px var(--font-ui);
}
/*
 * Off (something else runs, another Mac relays) or locked (its own change is saved, a switch of place is under way):
 * the select as it is, at the one dim value of an unavailable control. Its label and note stay at full strength.
 */
select:disabled,
select[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.left-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.left-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
}
.left-row + .left-row {
  border-top: 1px solid var(--line);
}
.left-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  unicode-bidi: isolate;
}
.disconnect {
  flex-flow: row wrap;
  align-items: center;
}
.disconnect > p {
  flex: 1 1 320px;
  color: var(--ink-2);
}
.confirm {
  flex: 1 1 100%;
  padding: 14px;
  border: 1px solid var(--danger);
  border-radius: var(--radius-card);
}
.confirm p {
  margin: 0 0 8px;
}
.keep-groups {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 8px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
@media (max-width: 600px) {
  .label {
    flex-basis: 100%;
  }
  .option {
    flex-direction: column;
  }
}
</style>
