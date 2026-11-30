<script setup lang="ts">
import { computed } from 'vue'
import { providerLabel, type CalendarSyncStatus, type MailAccountStatus, type MailServiceProvider } from '@tresso/core'
import AppIcon from '@/components/AppIcon.vue'
import ProviderMark from '@/components/ProviderMark.vue'
import type { MailProviderKind } from '@/components/providerMarks'
import { markKind } from './providers'

/**
 * Step 3: connected (the success states of the ConnectFlow board). The name on sent mail, how far the mail is, and the
 * account's calendars, with the one offer that fits them. The shared `cf-` classes come from ConnectMailDialog.vue.
 */
const props = defineProps<{
  address: string
  /** "Microsoft 365", "iCloud", "IMAP": what the account was connected with. */
  providerName: string
  /** A new sign-in found the account connected already and signed it in again. */
  existing: boolean
  status: MailAccountStatus
  statusDetail: string | null
  lastSyncedAt: string | null
  calendarStatus: CalendarSyncStatus
  calendarStatusDetail: string | null
  /** Calendars of this account that arrived so far. */
  calendarCount: number
  /** Google and Microsoft accounts can allow their calendars here; password accounts cannot. */
  canAllowCalendars: boolean
  /** Calendars were asked for at the provider, and not allowed there. */
  calendarsRefused: boolean
  /** The sign-in asked for calendars; false when the user switched them off (or for a password account). */
  calendarsRequested: boolean
  nameError: string | null
  /** Something that went wrong outside the name: allowing calendars, for one. */
  error: string | null
  /** The desktop app opened the provider's page to allow calendars. */
  calendarsInBrowser: boolean
  busy: boolean
}>()
const name = defineModel<string>('name', { required: true })
const emit = defineEmits<{ saveName: []; allowCalendars: []; addAnother: []; done: [] }>()

const SERVICE_PROVIDERS: readonly MailServiceProvider[] = ['google', 'outlook', 'm365', 'icloud', 'yahoo']

/**
 * The account's mark. The step gets the provider only as `providerName`, which the dialog makes with core's
 * `providerLabel` from the provider type of the connected account (and "IMAP" for a mail server account); it is never
 * typed by a user. So the label is turned back into that provider, and its mark comes from `markKind`. The address is
 * never looked at: a mail server account at a gmail.com address is "IMAP" and keeps the plain mail mark.
 */
const mark = computed<MailProviderKind>(() => {
  const service = SERVICE_PROVIDERS.find((candidate) => providerLabel(candidate) === props.providerName)
  return service === undefined ? 'mail' : markKind(service)
})

const mailProblem = computed(() => props.status === 'auth_failed' || props.status === 'error')

/** What the calendars row says, and the one small button that answers it, if any. */
const calendars = computed<{ text: string; button: string | null }>(() => {
  const count = props.calendarCount
  if (props.calendarStatus === 'active' || count > 0) {
    return count > 0
      ? { text: `${count === 1 ? '1 calendar' : `${count} calendars`} found. They show up in Calendar in a minute.`, button: null }
      : { text: 'Looking for your calendars...', button: null }
  }
  // The desktop app opened the provider's page: the accounts page shows how it went.
  if (props.calendarsInBrowser) return { text: 'Continue in your browser. The result shows under Settings, Accounts.', button: null }
  // Switched off before signing in: the account has no calendar access, whatever the worker has said so far.
  if (props.canAllowCalendars && !props.calendarsRequested && (props.calendarStatus === 'unknown' || props.calendarStatus === 'not_granted')) {
    return { text: 'Not synced. You can turn this on now or later in Settings.', button: 'Turn on' }
  }
  if (props.calendarStatus === 'not_granted' && props.canAllowCalendars) {
    return props.calendarsRefused
      ? { text: 'Calendars were not allowed. You can allow them now or later in Settings.', button: 'Allow calendar access' }
      : { text: 'Not synced. You can turn this on now or later in Settings.', button: 'Turn on' }
  }
  if (props.calendarStatus === 'unknown') return { text: 'Looking for your calendars...', button: null }
  if (props.calendarStatus === 'unsupported' || props.calendarStatus === 'not_granted') return { text: 'Not available for this account yet.', button: null }

  return { text: props.calendarStatusDetail ?? 'Not available for this account yet.', button: null }
})

// While a request of the dialog runs, the buttons stay where they are (and keep focus) but ignore a press.
function allowCalendars(): void {
  if (!props.busy) emit('allowCalendars')
}

function done(): void {
  if (!props.busy) emit('done')
}
</script>

<template>
  <div class="cf-intro">
    <span class="cf-mark ok" aria-hidden="true"
      ><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg
    ></span>
    <div class="cf-heading">
      <h1 id="connect-title" tabindex="-1">{{ existing ? 'Already connected' : "You're connected" }}</h1>
      <p class="cf-lead">
        <template v-if="existing">{{ address }} was already connected, so we signed it in again.</template>
        <template v-else>{{ address }}, {{ providerName }}</template>
      </p>
    </div>
  </div>

  <div class="cf-field">
    <label for="connect-name" class="cf-label">Your name on sent mail</label>
    <input
      id="connect-name"
      v-model="name"
      maxlength="120"
      autocomplete="name"
      aria-describedby="connect-name-note"
      :aria-invalid="nameError ? 'true' : undefined"
      @blur="emit('saveName')"
    />
    <span v-if="nameError" id="connect-name-note" class="cf-error" role="alert">{{ nameError }}</span>
    <span v-else id="connect-name-note" class="cf-hint">People see: {{ name.trim() }} &lt;{{ address }}&gt;</span>
  </div>

  <div class="cf-panel">
    <div class="cf-panel-row">
      <ProviderMark :kind="mark" tone="ink" :size="18" />
      <span class="cf-panel-text">
        <span class="cf-strong">Getting your mail</span>
        <span
          v-if="!mailProblem"
          class="bar"
          role="progressbar"
          aria-label="Getting your mail"
          :aria-valuenow="lastSyncedAt ? 100 : undefined"
          aria-valuemin="0"
          aria-valuemax="100"
          ><span class="fill" :class="{ full: lastSyncedAt !== null }"
        /></span>
        <span role="status" class="row-status">
          <template v-if="mailProblem">
            <span class="cf-error">{{ status === 'auth_failed' ? 'Tresso could not sign in to this account.' : 'Syncing this account failed.' }}</span>
            <span v-if="statusDetail" class="cf-technical">{{ statusDetail }}</span>
          </template>
          <span v-else class="cf-hint">Newest mail first, so you can start reading right away.</span>
        </span>
      </span>
    </div>
    <div class="cf-panel-row">
      <AppIcon name="calendar" class="row-icon" />
      <span class="cf-panel-text">
        <span class="cf-strong">Calendars</span>
        <span class="cf-hint" role="status">{{ calendars.text }}</span>
      </span>
      <button
        v-if="calendars.button"
        type="button"
        class="button cf-small"
        :aria-disabled="busy ? 'true' : undefined"
        :aria-busy="busy ? 'true' : undefined"
        @click="allowCalendars"
      >
        {{ calendars.button }}
      </button>
    </div>
  </div>

  <div v-if="error" class="cf-danger-row" role="alert"><AppIcon name="error" /><span>{{ error }}</span></div>

  <div class="cf-footer">
    <button type="button" class="button button-quiet" @click="emit('addAnother')">Add another account</button>
    <button type="button" class="button button-primary" :aria-disabled="busy ? 'true' : undefined" :aria-busy="busy ? 'true' : undefined" @click="done">Done</button>
  </div>
</template>

<style scoped>
.row-icon {
  flex-shrink: 0;
  color: var(--ink-2);
}
.row-status {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
/* Dimmed like a disabled button while the dialog works, but still focusable, so focus stays where it was. */
.button[aria-disabled='true'] {
  opacity: 0.55;
  cursor: default;
}
.button-primary[aria-disabled='true']:hover {
  background: var(--ink);
}
.button[aria-disabled='true']:active {
  transform: none;
}
.bar {
  position: relative;
  display: block;
  height: 4px;
  margin: 6px 0 4px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--line);
}
.fill {
  position: absolute;
  inset: 0 auto 0 0;
  width: 38%;
  border-radius: 999px;
  background: var(--ink);
  animation: indeterminate 1.4s var(--ease-out) infinite;
}
.fill.full {
  width: 100%;
  animation: none;
}
@keyframes indeterminate {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(270%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .fill {
    animation: none;
  }
}
</style>
