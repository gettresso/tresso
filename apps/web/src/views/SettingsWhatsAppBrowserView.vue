<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { accountSubtitle, type SyncedChatAccount } from '@tresso/core'
import { useChatsStore } from '@/stores/chats'
import { chatName } from '@/components/chat/chatTexts'
import { deviceLabel, LEFT_OUT_KEPT, linkedAge, otherRelayText } from '@/components/chat/whatsappTexts'
import AppIcon from '@/components/AppIcon.vue'
import ProviderMark from '@/components/ProviderMark.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'

/**
 * Settings, WhatsApp in the browser (the WhatsApp plan's WP11): what the server's chat account says, read only. The
 * browser has no bridge: connecting, the relay, the bridge, the link, where the chats live and which chats come in are
 * changed on the Mac that relays WhatsApp. Only Notify me, a setting the server keeps, can be changed here, and the
 * chats can always be removed from the server (also when the Mac is lost), after a confirmation. The chats left out
 * are listed with why they cannot be taken back in here. Without a chat account in the copy the router keeps
 * this page closed, and the page goes back to Accounts when the account goes while it is open.
 */
const chats = useChatsStore()
const router = useRouter()

const saving = ref(false)
const error = ref<string | null>(null)
const confirmingRemove = ref(false)
const removing = ref(false)
const removeError = ref<string | null>(null)

/** The server's account as last seen. */
const lastSeen = ref<SyncedChatAccount | null>(chats.serverAccount)
watch(
  () => chats.serverAccount,
  (current) => {
    if (current !== null) {
      lastSeen.value = current
    }
  },
)
/**
 * The account the page shows: the copy's, or while a removal runs the one it removes, so the page stays as it was (Remove
 * busy, with the focus) until the route leaves for Accounts. Without one (the copy is closed or opening) the page says
 * "Loading WhatsApp…".
 */
const account = computed(() => chats.serverAccount ?? (removing.value ? lastSeen.value : null))
/** For "offline, last heard from 2 hours ago" and "Linked 3 days ago"; moves once a minute. */
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | null = null
const removeButton = ref<HTMLButtonElement | null>(null)
const removeCancel = ref<HTMLButtonElement | null>(null)

// The confirmation takes focus on Cancel when it opens, and gives it back to the button when it closes.
watch(confirmingRemove, async (open) => {
  await nextTick()
  ;(open ? removeCancel.value : removeButton.value)?.focus()
})

/**
 * Remove, in the confirmation: busy and locked while the server removes (aria-disabled and aria-busy, a press does
 * nothing), so it keeps the focus; after a refusal the focus is still on it, next to the reason. Nothing happens while
 * the copy has no account to remove (it is closed or opening).
 */
async function remove(): Promise<void> {
  if (removing.value || chats.serverAccount === null) {
    return
  }
  removing.value = true
  removeError.value = null
  try {
    await chats.removeFromServer()
  } catch (cause) {
    removeError.value = cause instanceof Error ? cause.message : 'Your Tresso server could not take this change just now. Try again.'
    removing.value = false
  }
  // Removed: gone from the server and from this copy, so the page leaves for Accounts (the watcher below). Until it has,
  // the question stays with Remove busy and the focus on it: there is nothing left to do here.
}

/** Cancel and Escape: no answer while the removal runs, as Cancel is off then. */
function keepWhatsApp(): void {
  if (!removing.value) {
    confirmingRemove.value = false
  }
}

const relay = computed(() => deviceLabel(account.value?.relayDeviceName ?? null))
/** The relaying Mac as the plan names it (`the Tresso app on <relay device name>`). */
const connectedLine = computed(() => `WhatsApp is connected through the Tresso app on ${relay.value}.`)

/** The pill next to the title: whether the relaying Mac brings messages in and sends replies now. */
const pill = computed<{ text: string; ok: boolean }>(() => {
  const current = account.value
  if (current === null) return { text: 'Not connected', ok: false }
  if (!current.relayOnline) return { text: 'Mac offline', ok: false }
  if (current.link === 'unlinked') return { text: 'Not linked', ok: false }
  if (current.bridge === 'stopped') return { text: 'Stopped', ok: false }
  return { text: 'Connected', ok: true }
})

const relayRow = computed(() => {
  const current = account.value
  return current === null
    ? { value: '', ok: false }
    : { value: otherRelayText({ name: current.relayDeviceName, online: current.relayOnline, offlineSince: current.relayOfflineSince }, now.value), ok: current.relayOnline }
})
const bridgeRow = computed(() => (account.value?.bridge === 'running' ? { value: 'Running', ok: true } : { value: 'Not running', ok: false }))
const linkRow = computed(() => {
  const current = account.value
  if (current?.link === 'linked') return { value: linkedAge(current.linkedAt, now.value), ok: true }
  if (current?.link === 'unlinked') return { value: 'Not linked. Nothing comes in or goes out.', ok: false }
  return { value: 'Not known.', ok: false }
})
const groupsValue = computed(() => (account.value?.includeGroups === false ? 'Direct chats only' : 'Direct chats and groups'))
const leftOutRows = computed(() => chats.leftOut.map((chat) => ({ id: chat.id, name: chatName(chat) })))

/**
 * The switch shows what the server holds until it answered: it moves once the server took the change. Meanwhile it is
 * locked, so it keeps the focus and a second press does nothing.
 */
async function setNotify(wanted: boolean): Promise<void> {
  if (saving.value) {
    return
  }
  saving.value = true
  error.value = null
  try {
    await chats.setNotify(wanted)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Your Tresso server could not take this change just now. Try again.'
  } finally {
    saving.value = false
  }
}

// The account went (disconnected on the Mac, or "Only this Mac" chosen there): nothing of WhatsApp shows here then.
watch(
  () => chats.serverChecked && !chats.enabled,
  (gone) => {
    if (gone) {
      void router.replace({ name: 'settings-accounts' })
    }
  },
  { immediate: true },
)

onMounted(() => {
  clock = setInterval(() => (now.value = Date.now()), 60_000)
})
onBeforeUnmount(() => {
  if (clock !== null) clearInterval(clock)
})
</script>

<template>
  <section class="whatsapp">
    <p v-if="account === null" class="state" role="status">Loading WhatsApp…</p>

    <template v-else>
      <header class="header">
        <RouterLink :to="{ name: 'settings-accounts' }" class="back" aria-label="Back to accounts"><AppIcon name="back" :size="18" /></RouterLink>
        <ProviderMark kind="whatsapp" :size="40" />
        <div class="who">
          <h2>WhatsApp</h2>
          <span class="line" dir="auto">{{ accountSubtitle(account, '') }}</span>
        </div>
        <!-- No pill for the normal state: the rows say it. -->
        <span v-if="!pill.ok" class="pill">{{ pill.text }}</span>
      </header>

      <div class="panel">
        <p dir="auto">{{ connectedLine }}</p>
        <p class="option-note">The connection, the link to your phone and where your chats live are changed in Tresso on that Mac.</p>
      </div>

      <section class="panel rows" aria-label="Connection">
        <div class="row">
          <span class="label">Relaying Mac</span>
          <span class="value" dir="auto"><span class="dot" :class="{ ok: relayRow.ok }" aria-hidden="true" />{{ relayRow.value }}</span>
        </div>
        <div class="row">
          <span class="label">On your Mac</span>
          <span class="value"><span class="dot" :class="{ ok: bridgeRow.ok }" aria-hidden="true" />{{ bridgeRow.value }}</span>
        </div>
        <div class="row">
          <span class="label">Linked to phone</span>
          <span class="value"><span class="dot" :class="{ ok: linkRow.ok }" aria-hidden="true" />{{ linkRow.value }}</span>
        </div>
        <p v-if="!account.relayOnline" class="detail">Both are as your Mac last reported them.</p>
      </section>

      <section class="panel options" aria-labelledby="wa-messages">
        <h3 id="wa-messages">Messages</h3>
        <div class="option">
          <span class="option-text">
            <span class="option-label">Chats to bring in</span>
            <span class="option-note">Change this on the Mac that relays WhatsApp.</span>
          </span>
          <span class="option-value">{{ groupsValue }}</span>
        </div>
        <div class="option">
          <span class="option-text">
            <label id="wa-notify-label" for="wa-notify" class="option-label">Notify me</label>
            <span id="wa-notify-note" class="option-note">
              Push notifications on your phone for new WhatsApp messages, naming the chat only, and notifications on the Mac that relays WhatsApp. This browser shows none.
            </span>
          </span>
          <ToggleSwitch
            id="wa-notify"
            :model-value="account.notify"
            labelledby="wa-notify-label"
            :describedby="saving ? 'wa-notify-note wa-saving' : 'wa-notify-note'"
            :locked="saving"
            @update:model-value="setNotify"
          />
          <!-- Why the switch takes no press while the server takes the change: read with it. -->
          <span id="wa-saving" hidden>Your changes are being saved.</span>
        </div>
        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      </section>

      <section v-if="leftOutRows.length > 0" class="panel left-out" aria-labelledby="wa-left-out">
        <h3 id="wa-left-out">Chats left out</h3>
        <p class="option-note">
          Tresso does not read these chats; WhatsApp keeps them. {{ LEFT_OUT_KEPT }} Take chats back in on the Mac that relays WhatsApp: only it reads its WhatsApp messages again.
        </p>
        <ul class="left-list">
          <li v-for="row in leftOutRows" :key="row.id" class="left-row" dir="auto">{{ row.name }}</li>
        </ul>
      </section>

      <section class="panel remove" aria-label="Remove">
        <p>Removing WhatsApp from your Tresso server deletes your chats there and on every device, also when the Mac that relays them is gone.</p>
        <button ref="removeButton" type="button" class="button button-danger" :disabled="removing" @click="confirmingRemove = true">Remove WhatsApp from your Tresso server</button>
        <div v-if="confirmingRemove" class="confirm" role="alertdialog" aria-labelledby="wa-remove-title" aria-describedby="wa-remove-body" @keydown.esc.prevent="keepWhatsApp">
          <p id="wa-remove-title"><strong>Remove WhatsApp from your Tresso server?</strong></p>
          <p id="wa-remove-body">
            Your chats, messages and waiting replies are removed from your Tresso server and from every device; waiting replies are not sent. Your Mac disconnects WhatsApp in Tresso when it
            is next online, and unlinks itself from your phone. WhatsApp on your phone keeps everything.
          </p>
          <div class="actions">
            <button
              type="button"
              class="button button-danger"
              :aria-disabled="removing ? 'true' : undefined"
              :aria-busy="removing ? 'true' : undefined"
              @click="remove"
            >
              {{ removing ? 'Removing…' : 'Remove' }}
            </button>
            <button ref="removeCancel" type="button" class="button button-quiet" :disabled="removing" @click="keepWhatsApp">Cancel</button>
          </div>
          <p v-if="removeError" class="form-error" role="alert">{{ removeError }}</p>
        </div>
      </section>
    </template>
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
.detail {
  padding: 0 0 12px;
  color: var(--ink-2);
  font-size: 13px;
  line-height: 19px;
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
.option-value {
  flex-shrink: 0;
  color: var(--ink);
}
.left-list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.left-row {
  overflow: hidden;
  padding: 8px 0;
  white-space: nowrap;
  text-overflow: ellipsis;
  unicode-bidi: isolate;
}
.remove {
  flex-flow: row wrap;
  align-items: center;
}
.remove > p {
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
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
/* Remove while the server removes: busy and locked, so it keeps the focus, at the one dim value of an unavailable control. */
.button[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.button[aria-disabled='true']:active {
  transform: none;
}
.left-row + .left-row {
  border-top: 1px solid var(--line);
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
