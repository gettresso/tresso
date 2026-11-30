<script setup lang="ts">
import { computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { accountAttention, accountSyncMeta, NO_UNSUBSCRIBE_ON_IMAP, oneClickUnsubscribeAvailable, providerName, readerTimeZone, signInProvider, type MailAccount, type ProviderFeature } from '@tresso/core'
import { ApiError, errorMessage } from '@/api/errors'
import { displayNameSchema } from '@/forms/accounts'
import { useAccountsStore } from '@/stores/accounts'
import AttentionRow from '@/components/AttentionRow.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import ListRow from '@/components/ListRow.vue'
import MenuButton, { type MenuItem } from '@/components/MenuButton.vue'
import ProviderAccountForm from '@/components/ProviderAccountForm.vue'
import ProviderMark from '@/components/ProviderMark.vue'
import { markForAccount } from '@/components/providerMarks'
import ServerAccountForm from '@/components/ServerAccountForm.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'

/**
 * One mail account in Settings, Accounts, as one calm row (the SettingsAccounts board): its mark, name and address,
 * when it last synced (or a Paused pill), and a More menu with the rare actions. Under it at most one attention line,
 * only when the user has to act (see accountAttention). Rename edits the name in place; Server settings opens the
 * server form of a mail-server account under the row; Remove account asks first. Close, Rename and Remove account ask
 * before they close Server settings that hold unsaved changes (the form's discard question). A changed name asks the
 * same before the attention line's button takes the row away from it, and before the page is left; Cancel and Escape
 * are the user's own way to let it go.
 */
const props = withDefaults(
  defineProps<{
    account: MailAccount
    /**
     * Whether Save changes in this account's Server settings is the page's one ink button. False while the page gives
     * the ink to the Server settings of another account, used after these.
     */
    primarySave?: boolean
  }>(),
  { primarySave: true },
)

const emit = defineEmits<{
  /**
   * true when the Server settings open, and again whenever the focus or a click goes into them; false when they close,
   * also when the row goes while they are open. The page gives its one ink button to the settings used last.
   */
  serverSettings: [open: boolean]
  /**
   * The user removed this account here, and its row is going with it, the focus and the row's status line included:
   * the page says it was removed and moves the focus on.
   */
  removed: []
}>()

const accounts = useAccountsStore()
const id = useId()
const row = ref<InstanceType<typeof ListRow> | null>(null)
const nameInput = ref<HTMLInputElement | null>(null)
const signIn = ref<InstanceType<typeof ProviderAccountForm> | null>(null)
const serverForm = ref<InstanceType<typeof ServerAccountForm> | null>(null)

/** Gmail and Microsoft 365 accounts sign in with their provider; the others have a password and servers. */
const provider = computed(() => signInProvider(props.account))
const servers = computed(() => {
  const { username, imap, smtp } = props.account
  return username !== null && imap !== null && smtp !== null ? { username, imap, smtp } : null
})

const attention = computed(() => accountAttention(props.account))
/**
 * The clock the meta is read against ("Synced 14:20" today, "Fri 14:20" later). The page loads its accounts on
 * mount and after a sign-in, so the clock is read again when the account changes and whenever the page becomes
 * visible: a page left open overnight says the day once the user looks at it again.
 */
const now = ref(Date.now())
const meta = computed(() => accountSyncMeta(props.account, now.value, readerTimeZone()))
watch(
  () => props.account,
  () => {
    now.value = Date.now()
  },
)
function readClock(): void {
  if (document.visibilityState === 'visible') now.value = Date.now()
}
onMounted(() => document.addEventListener('visibilitychange', readClock))
onBeforeUnmount(() => document.removeEventListener('visibilitychange', readClock))

const saving = ref(false)
/** Said to a screen reader once an action from the menu is done; the row itself shows the new state. */
const message = ref<string | null>(null)
const error = ref<string | null>(null)
const confirmingRemoval = ref(false)
const serverSettingsOpen = ref(false)

/** The Server settings as the row shows them: open, for an account with servers. */
const serverSettingsShown = computed(() => serverSettingsOpen.value && servers.value !== null)
// Every way they open or close (the menu, the attention line, Close, Rename, Remove account) passes here.
watch(serverSettingsShown, (shown) => emit('serverSettings', shown))
onBeforeUnmount(() => {
  if (serverSettingsShown.value) emit('serverSettings', false)
})
/** The focus or a click went into the open Server settings: the user is at them now. */
function serverSettingsUsed(): void {
  emit('serverSettings', true)
}

/**
 * The way a row lets an action wait on the question about one edit's unsaved changes (`mayGo`): the action runs at once
 * when there are none, else on "Discard changes" (or once a save on its way has saved them); on "Keep editing" it does
 * not run, and `kept` does. Of the actions waiting on the same question only the one asked for last goes ahead. An
 * action on another edit's question leaves them alone: it does not wait on this one.
 */
function waitingOn(mayGo: () => Promise<boolean>): (go: () => void, kept?: () => void) => Promise<void> {
  let lastAsked = 0
  return async (go, kept) => {
    const asked = ++lastAsked
    const answer = await mayGo()
    if (asked !== lastAsked) return
    if (answer) go()
    else kept?.()
  }
}

/** Actions that close the open Server settings (Close, Rename, Remove account): their form asks first. */
const whenServerSettingsMayClose = waitingOn(() => serverForm.value?.confirmLeave() ?? Promise.resolve(true))

const renaming = ref(false)
const draft = ref('')
const nameError = ref<string | null>(null)
/** Save shows once the name, without the spaces around it, is another one; Cancel shows all along. */
const nameChanged = computed(() => draft.value.trim() !== props.account.displayName)

/**
 * The question about a changed name. It is there only while a name is typed, so only then does leaving the page ask (as
 * on the other settings pages, through useDiscardGuard), and it shows "Discard your changes to <address>?" in the row
 * when it asks. The row asks it with `confirmLeave` before its attention line takes the row away from the field.
 */
const NameQuestion = defineComponent({
  props: {
    changed: { type: Boolean, required: true },
    saving: { type: Boolean, required: true },
    address: { type: String, required: true },
  },
  setup(field, { expose }) {
    const guard = useDiscardGuard({ dirty: () => field.changed, saving: () => field.saving, name: () => field.address })
    expose({ confirmLeave: guard.confirmLeave })
    return () => (guard.asking.value ? h(DiscardQuestion, { ...guard.question.value, onDiscard: guard.discard, onKeep: guard.keep }) : null)
  },
})
const nameQuestion = ref<{ confirmLeave: () => Promise<boolean> } | null>(null)

/** Actions that take the row away from a name being typed (the attention line's button): its question asks first. */
const whenNameMayGo = waitingOn(() => nameQuestion.value?.confirmLeave() ?? Promise.resolve(true))

const moreLabel = computed(() => `More for ${props.account.emailAddress}`)
const menuItems = computed<MenuItem[]>(() => {
  const items: MenuItem[] = [{ id: 'rename', label: 'Rename' }]
  if (provider.value !== null) items.push({ id: 'sign-in', label: 'Sign in again' })
  else if (servers.value !== null) items.push({ id: 'server-settings', label: 'Server settings' })
  // A paused account resumes; one whose mail does not arrive is fixed first, as before.
  if (props.account.status === 'active' || props.account.status === 'paused') {
    items.push({ id: 'pause', label: props.account.status === 'paused' ? 'Resume syncing' : 'Pause syncing' })
  }
  items.push({ id: 'remove', label: 'Remove account', danger: true })
  return items
})
/** The attention line's button, when this account can do what it asks. */
const attentionAction = computed(() => {
  const action = attention.value?.action
  if (action === undefined) return undefined
  if (action.kind === 'server-settings') return servers.value !== null ? action.label : undefined
  return provider.value !== null ? action.label : undefined
})
/**
 * The why under the attention line. ServerAccountForm says a server account's calendar problem itself, so the line
 * steps back while its server settings are open; what the mail server said stays, the form does not show it.
 */
const attentionDetail = computed(() => {
  const value = attention.value
  if (!value?.detail) return null
  const mailProblem = props.account.status === 'auth_failed' || props.account.status === 'error'
  const calendarInForm = serverSettingsOpen.value && provider.value === null && !mailProblem
  return calendarInForm ? null : value.detail
})
/** The same button stands under several accounts: a screen reader hears which one, after the visible words. */
const attentionActionLabel = computed(() => {
  const action = attention.value?.action
  if (action === undefined) return undefined
  return `${action.kind === 'allow-calendar' ? 'Allow calendar access' : action.label} for ${props.account.emailAddress}`
})

function rowElement(): HTMLElement | null {
  return (row.value?.$el as HTMLElement | undefined) ?? null
}

async function focusMore(): Promise<void> {
  await nextTick()
  rowElement()?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus()
}

function choose(item: string): void {
  // The old buttons were disabled while a request ran: nothing starts until it is done. The menu closed without
  // handing the focus back, so it goes to the More button.
  if (saving.value) {
    void focusMore()
    return
  }
  message.value = null
  error.value = null
  switch (item) {
    // Rename and Remove account close the Server settings: they ask first when something typed there would go. On
    // "Keep editing" the focus goes back to the More button the choice came from.
    case 'rename':
      void whenServerSettingsMayClose(() => void startRename(), () => void focusMore())
      break
    case 'sign-in':
      void signInAgain()
      void focusMore()
      break
    case 'server-settings':
      void openServerSettings()
      break
    case 'pause':
      void togglePause().then(focusMore)
      break
    case 'remove':
      void whenServerSettingsMayClose(() => void askRemoval(), () => void focusMore())
      break
  }
}

/**
 * The attention line's button. While a changed name is typed it would take the row away from it (to the server
 * settings, or to the provider's page), so it asks first; on "Keep editing" the name stays as it is.
 */
function act(): void {
  const action = attention.value?.action
  if (action === undefined) return
  void whenNameMayGo(() => {
    if (action.kind === 'server-settings') {
      void openServerSettings()
    } else {
      renaming.value = false
      void signInAgain(action.kind === 'allow-calendar' ? ['calendar'] : undefined)
    }
  })
}

function signInAgain(features?: ProviderFeature[]): Promise<void> {
  return signIn.value?.signInAgain(features) ?? Promise.resolve()
}

async function startRename(): Promise<void> {
  serverSettingsOpen.value = false
  confirmingRemoval.value = false
  draft.value = props.account.displayName
  nameError.value = null
  renaming.value = true
  await nextTick()
  nameInput.value?.focus()
}

function cancelRename(): void {
  if (saving.value) return
  renaming.value = false
  nameError.value = null
  void focusMore()
}

async function saveName(): Promise<void> {
  if (saving.value) return
  const parsed = displayNameSchema.safeParse(draft.value)
  if (!parsed.success) {
    nameError.value = parsed.error.issues[0]?.message ?? null
    return
  }
  if (parsed.data === props.account.displayName) {
    cancelRename()
    return
  }
  saving.value = true
  nameError.value = null
  try {
    await accounts.update(props.account.id, { displayName: parsed.data })
    renaming.value = false
    message.value = 'Name saved.'
    void focusMore()
  } catch (e) {
    nameError.value = e instanceof ApiError && e.violations.displayName ? e.violations.displayName : errorMessage(e)
    // The name typed stays; the focus goes back to it (from Save) to correct it.
    void nextTick(() => nameInput.value?.focus())
  } finally {
    saving.value = false
  }
}

async function openServerSettings(): Promise<void> {
  renaming.value = false
  confirmingRemoval.value = false
  serverSettingsOpen.value = true
  await nextTick()
  rowElement()?.querySelector<HTMLInputElement>('.server input')?.focus()
}

/** Close asks first when something typed in the settings would go; on "Keep editing" the focus is back on Close. */
function closeServerSettings(): void {
  void whenServerSettingsMayClose(() => {
    serverSettingsOpen.value = false
    void focusMore()
  })
}

async function askRemoval(): Promise<void> {
  renaming.value = false
  serverSettingsOpen.value = false
  confirmingRemoval.value = true
  await nextTick()
  rowElement()?.querySelector<HTMLButtonElement>('.confirm .keep')?.focus()
}

/** Keep it in the question. While the removal runs it is too late to keep the account: a press does nothing. */
function keepAccount(): void {
  if (removing.value) return
  confirmingRemoval.value = false
  void focusMore()
}

async function run(action: () => Promise<unknown>, done: string): Promise<void> {
  saving.value = true
  error.value = null
  message.value = null
  try {
    await action()
    message.value = done
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    saving.value = false
  }
}

function togglePause(): Promise<void> {
  const paused = props.account.status === 'paused'
  return run(() => accounts.update(props.account.id, { status: paused ? 'active' : 'paused' }), paused ? 'Syncing resumed.' : 'Syncing paused.')
}

/** Remove account in the question was pressed and has not failed: once the row goes, the page hears it. */
const removing = ref(false)
onBeforeUnmount(() => {
  if (removing.value) emit('removed')
})

/**
 * Remove account in the question. The row goes with the account, so what it would say goes too: the page says
 * "Removed." and moves the focus on (`removed`). A failure stays here, with the question. A press while the removal
 * runs does nothing.
 */
async function remove(): Promise<void> {
  if (saving.value) return
  saving.value = true
  error.value = null
  message.value = null
  removing.value = true
  try {
    await accounts.remove(props.account.id)
  } catch (e) {
    removing.value = false
    error.value = errorMessage(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <ListRow ref="row" :id="`account-${account.id}`" class="account" :aria-label="account.displayName" tabindex="-1">
    <template #mark>
      <ProviderMark :kind="markForAccount(account)" />
    </template>

    <template v-if="renaming" #text>
      <form :id="`${id}-rename`" class="rename" novalidate @submit.prevent="saveName" @keydown.esc.prevent="cancelRename">
        <input
          ref="nameInput"
          v-model="draft"
          class="name-field"
          aria-label="Display name"
          maxlength="120"
          dir="auto"
          :readonly="saving"
          @keydown.enter.prevent="saveName"
          :aria-invalid="nameError ? 'true' : undefined"
          :aria-describedby="nameError ? `${id}-recipients ${id}-name-error` : `${id}-recipients`"
        />
        <span :id="`${id}-recipients`" class="recipients">Recipients see: <bdi>{{ draft }}</bdi> &lt;<bdi>{{ account.emailAddress }}</bdi>&gt;</span>
        <span v-if="nameError" :id="`${id}-name-error`" class="name-error" role="alert">{{ nameError }}</span>
      </form>
    </template>
    <template v-else #title>
      <span dir="auto">{{ account.displayName }}</span>
    </template>
    <template v-if="!renaming" #line>
      <span dir="auto">{{ account.emailAddress }}</span>
    </template>

    <template v-if="!renaming && (account.status === 'paused' || meta)" #meta>
      <span v-if="account.status === 'paused'" class="paused">Paused</span>
      <template v-else>{{ meta }}</template>
    </template>

    <template v-if="!renaming" #action>
      <MenuButton variant="more" :label="moreLabel" :menu-label="moreLabel" :items="menuItems" @choose="choose" />
    </template>
    <template v-else #action>
      <!-- Never disabled while the name saves, so the focus stays: aria-disabled, and a press does nothing. -->
      <span class="rename-actions">
        <button v-if="nameChanged" type="submit" :form="`${id}-rename`" class="button row-button" :aria-disabled="saving ? 'true' : undefined">Save</button>
        <button type="button" class="button button-quiet row-button" :aria-disabled="saving ? 'true' : undefined" @click="cancelRename">Cancel</button>
      </span>
    </template>

    <NameQuestion v-if="renaming" ref="nameQuestion" :changed="nameChanged" :saving="saving" :address="account.emailAddress" />

    <template v-if="attention">
      <AttentionRow :tone="attention.tone" :text="attention.text" :action="attentionAction" :action-label="attentionAction ? attentionActionLabel : undefined" @act="act" />
      <p v-if="attentionDetail" class="detail" dir="auto">{{ attentionDetail }}</p>
    </template>

    <ProviderAccountForm v-if="provider !== null" ref="signIn" :account="account" :provider="provider" />

    <section v-if="serverSettingsOpen && servers !== null" class="server" :aria-labelledby="`${id}-server`" @focusin="serverSettingsUsed" @pointerdown="serverSettingsUsed">
      <!-- Several accounts can have theirs open: the title names the account for a screen reader, and describes the buttons. -->
      <div class="server-head">
        <h3 :id="`${id}-server`">
          Server settings<span class="visually-hidden"> for <bdi>{{ account.emailAddress }}</bdi></span>
        </h3>
        <button type="button" class="button button-quiet row-button" :aria-describedby="`${id}-server`" @click="closeServerSettings">Close</button>
      </div>
      <p v-if="!oneClickUnsubscribeAvailable(account)" class="note">{{ NO_UNSUBSCRIBE_ON_IMAP }}</p>
      <ServerAccountForm ref="serverForm" :account="account" :servers="servers" :primary="primarySave" :describedby="`${id}-server`" />
    </section>

    <p v-if="error" class="form-error" role="alert">{{ error }}</p>
    <p class="visually-hidden" role="status">{{ message }}</p>

    <div v-if="confirmingRemoval" class="confirm" role="alertdialog" :aria-labelledby="`${id}-remove`">
      <p :id="`${id}-remove`">
        <strong>Remove <bdi>{{ account.emailAddress }}</bdi>?</strong>
      </p>
      <p>
        Its mail disappears from Tresso on every device. Nothing is deleted at your provider, and you can add the account again later.
        <template v-if="provider !== null">Tresso also deletes its access to your {{ providerName(provider) }} account.</template>
      </p>
      <!-- Never disabled while the account is removed, so the focus stays: aria-disabled, and a press does nothing. -->
      <div class="actions">
        <button type="button" class="button button-danger" :aria-disabled="saving ? 'true' : undefined" @click="remove">Remove account</button>
        <button type="button" class="button button-quiet keep" :aria-disabled="removing ? 'true' : undefined" @click="keepAccount">Keep it</button>
      </div>
    </div>
  </ListRow>
</template>

<style scoped>
/* The focus a link to this account (#account-<id>) moves here shows on the whole row. */
.account:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
  border-radius: var(--radius-row);
}
/* Grey, as the board's Paused state: no state of an account is a coloured pill. */
.paused {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--tile);
  color: var(--ink-2);
  font-size: 12px;
  font-weight: 600;
}
.rename {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.name-field {
  width: 100%;
  max-width: 320px;
  height: 32px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  background: var(--paper);
  color: var(--ink);
  font: 600 14px var(--font-ui);
}
.name-field:focus {
  border-color: var(--focus);
}
.name-field[aria-invalid='true'] {
  border-color: var(--danger);
}
/* Read only while the name is saved: the field at the one dim value of an unavailable control; the line under it stays. */
.name-field[readonly] {
  opacity: 0.4;
  cursor: default;
}
.recipients {
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-2);
  overflow-wrap: anywhere;
}
.name-error {
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--danger);
}
.rename-actions {
  display: flex;
  gap: 4px;
}
/* The outlined row button (Save) and the quiet one beside it: 32 high, as on the board. */
.row-button {
  height: 32px;
  padding: 0 12px;
}
.rename-actions .button:not(.button-quiet) {
  border: 1px solid var(--line-strong);
  background: var(--paper);
  color: var(--ink);
}
.rename-actions .button-quiet {
  padding: 0 10px;
}
/*
 * Save and Cancel while the name saves, and the question's buttons while the account is removed: aria-disabled (never
 * disabled, so the focus stays), at the one dim value, and a press does nothing, so no hover or press shows either.
 */
.row-button[aria-disabled='true'],
.confirm .button[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.row-button.button-quiet[aria-disabled='true']:hover,
.confirm .button-quiet[aria-disabled='true']:hover {
  background: transparent;
}
.row-button[aria-disabled='true']:active,
.confirm .button[aria-disabled='true']:active {
  transform: none;
}
.server {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-top: 4px;
}
.server-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.server-head h3 {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}
/* Why, under the attention line it explains: closer than the row's 12 gap, in line with the line's own padding. */
.detail {
  margin: -6px 0 0;
  padding: 0 12px;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-2);
  overflow-wrap: anywhere;
}
.note {
  margin: 0;
  color: var(--ink-2);
  font-size: 13px;
}
.form-error {
  margin: 0;
  font-size: 13px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.confirm {
  padding: 14px;
  border: 1px solid var(--danger);
  border-radius: var(--radius-card);
}
.confirm p {
  margin: 0 0 8px;
}
</style>
