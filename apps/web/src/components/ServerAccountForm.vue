<script setup lang="ts">
import FieldLabel from '@/forms/FieldLabel.vue'
import { provideRequiredFields } from '@/forms/required'
import { computed, nextTick, ref, shallowRef, useId, watch, type WritableComputedRef } from 'vue'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import { foundCalendarUrl, type MailAccount, type MailAccountUpdate, type ServerSettings } from '@tresso/core'
import { ApiError, serverSaid } from '@/api/errors'
import { accountSchema, serverErrors, type AccountValues } from '@/forms/accounts'
import { useAccountsStore } from '@/stores/accounts'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import ServerFields from '@/components/ServerFields.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'

/**
 * The name, password and servers of an IMAP account, and the address of its calendars. Each message is tied to its
 * field and is no alert of its own: after a save that failed, the first field to fix takes focus, so it is read there.
 * A failure no field can show is the red line, the form's one alert.
 *
 * What is typed is never thrown away silently. A newer copy of the account (the page reads the accounts again after a
 * sync, for instance) moves only what is saved under the form; leaving the page asks first, and the row asks through
 * `confirmLeave` before it closes the form (Close, Rename, Remove account).
 */
const props = withDefaults(
  defineProps<{
    account: MailAccount
    servers: { username: string; imap: ServerSettings; smtp: ServerSettings }
    /**
     * Whether Save changes is the page's one ink button (one per view, Building blocks). False while the page gives the
     * ink to another form it has open: Save changes is quiet then, and saves all the same.
     */
    primary?: boolean
    /**
     * The id of what tells this form apart from another one open on the page: the title of its region, which names the
     * account. Save changes and Undo changes are described by it.
     */
    describedby?: string
  }>(),
  { primary: true, describedby: undefined },
)

provideRequiredFields(accountSchema)

const accounts = useAccountsStore()
const saving = ref(false)
const message = ref<string | null>(null)
const error = ref<string | null>(null)
const form = ref<HTMLFormElement | null>(null)
const redLine = ref<HTMLElement | null>(null)
const id = useId()

/**
 * What is saved in an account, as the form's values: the password is never read back, so it is empty. The servers are
 * the account's own; the page's `servers` stand in only where the account has none.
 */
function savedValues(account: MailAccount): AccountValues {
  return {
    displayName: account.displayName,
    username: account.username ?? props.servers.username,
    password: '',
    imap: { ...(account.imap ?? props.servers.imap) },
    smtp: { ...(account.smtp ?? props.servers.smtp) },
    calendarUrl: account.calendarUrl ?? '',
  }
}

/** What is saved, as this form last took it in: the account the page handed in, or the answer to a save of its own. */
const saved = shallowRef<AccountValues>(savedValues(props.account))

const {
  defineField,
  handleSubmit,
  errors,
  resetForm,
  setErrors,
  setFieldValue,
  values: formValues,
} = useForm<AccountValues>({
  validationSchema: toTypedSchema(accountSchema),
  initialValues: savedValues(props.account),
})
const [displayName] = defineField('displayName')
const [username] = defineField('username')
const [password] = defineField('password')
const [calendarUrl] = defineField('calendarUrl')
const calendarUrlId = `${id}-calendar-url`

/**
 * One server as ServerFields edits it, held in the form as a field per setting. A message about "imap.port" (from the
 * schema or from the API) then stays with the port; one field for the whole server would take it over, and no setting
 * of that server would be marked or say why.
 */
function serverModel(server: 'imap' | 'smtp'): WritableComputedRef<ServerSettings> {
  const [host] = defineField(`${server}.host`)
  const [port] = defineField(`${server}.port`)
  const [security] = defineField(`${server}.security`)
  return computed<ServerSettings>({
    get: () => ({ host: host.value, port: port.value, security: security.value }),
    set: (settings) => {
      host.value = settings.host
      port.value = settings.port
      security.value = settings.security
    },
  })
}
const imap = serverModel('imap')
const smtp = serverModel('smtp')

/** What the calendar sync says about this account's calendar server, and an address it found to confirm. */
const calendarState = computed<{ text: string; found: string | null } | null>(() => {
  const { calendarStatus, calendarStatusDetail } = props.account
  switch (calendarStatus) {
    case 'unsupported':
      return { text: 'No calendar server found for this account. Enter its CalDAV address if your provider has one.', found: null }
    case 'unconfirmed':
      return { text: calendarStatusDetail ?? 'Tresso found a calendar server it cannot trust on its own. Confirm its address below.', found: foundCalendarUrl(props.account) }
    case 'auth_failed':
      return { text: calendarStatusDetail ?? 'The calendar server refused the username or password.', found: null }
    case 'error':
      return { text: calendarStatusDetail ?? 'Syncing the calendars failed. Tresso keeps retrying.', found: null }
    default:
      return null
  }
})

/**
 * The fields that what is saved fills, each read as a save sends it: the schema trims the spaces around names, servers
 * and the address. The password is not one of them: it is never read back.
 */
const SAVED_FIELDS = {
  displayName: (values: AccountValues) => values.displayName.trim(),
  username: (values: AccountValues) => values.username.trim(),
  'imap.host': (values: AccountValues) => values.imap.host.trim(),
  'imap.port': (values: AccountValues) => values.imap.port,
  'imap.security': (values: AccountValues) => values.imap.security,
  'smtp.host': (values: AccountValues) => values.smtp.host.trim(),
  'smtp.port': (values: AccountValues) => values.smtp.port,
  'smtp.security': (values: AccountValues) => values.smtp.security,
  calendarUrl: (values: AccountValues) => values.calendarUrl.trim(),
} as const
const SAVED_PATHS = Object.keys(SAVED_FIELDS) as (keyof typeof SAVED_FIELDS)[]

/** Whether the form holds changes that are not saved: a field that differs from what is saved, or a new password. */
const dirty = computed(() => formValues.password !== '' || SAVED_PATHS.some((path) => SAVED_FIELDS[path](formValues) !== SAVED_FIELDS[path](saved.value)))

/** What is saved changed under a field the user had changed; their change is kept. */
const changedElsewhere = ref(false)
const CHANGED_ELSEWHERE = 'These settings were changed elsewhere while you were editing them. Saving keeps your changes to the fields you edited.'

/**
 * Takes in what is saved now (`next`) without throwing away what was typed: a field the user did not change follows
 * it, a field they changed keeps their words. After a save of this form (`sent`: the values it sent), a field that
 * still holds what was sent takes what was saved, and the password empties; what was typed while the save ran stays.
 * When what is saved changed under a field the user had changed, the form says that their change is kept.
 */
function takeIn(next: AccountValues, sent: AccountValues | null): void {
  const before = saved.value
  let elsewhere = false
  for (const path of SAVED_PATHS) {
    const read = SAVED_FIELDS[path]
    const mine = read(formValues)
    const unchanged = sent === null ? mine === read(before) : mine === read(sent)
    if (unchanged) {
      if (mine !== read(next)) setFieldValue(path, read(next), false)
    } else if (sent === null && read(before) !== read(next) && mine !== read(next)) {
      elsewhere = true
    }
  }
  if (sent !== null && formValues.password === sent.password) setFieldValue('password', '', false)
  saved.value = next
  if (sent !== null) changedElsewhere.value = false
  else if (elsewhere) changedElsewhere.value = true
}

// A newer copy of the account (the page reads the accounts again after a sync, a pause, a change on another device):
// what is saved moves under the form, and what was typed stays. While a save of this form runs, its outcome takes it in.
watch(
  () => props.account,
  (account) => {
    if (!saving.value) takeIn(savedValues(account), null)
  },
)

const saveButton = ref<HTMLButtonElement | null>(null)
const undoButton = ref<HTMLButtonElement | null>(null)

/**
 * Takes the red line away. After a failure no field could show, it holds the focus, and a click does not move the focus
 * in Safari and the macOS app: while it still holds it, the focus goes to `next` first, so it never drops to the page.
 */
function dropRedLine(next: HTMLElement | null): void {
  if (redLine.value !== null && document.activeElement === redLine.value) next?.focus()
  error.value = null
}

// Nothing left to save (the user typed it back, undid it or saved it): the note about other changes has done its work,
// and a red line about changes that were not saved no longer has changes to be about. This is mostly Undo changes,
// which takes the focus when the red line held it.
watch(dirty, (now) => {
  if (now) return
  changedElsewhere.value = false
  dropRedLine(undoButton.value)
})

/** Puts every field back to what is saved now, without any message under it. */
function reset(): void {
  const now = saved.value
  resetForm({ values: { ...now, imap: { ...now.imap }, smtp: { ...now.smtp } } })
  changedElsewhere.value = false
}

/**
 * A press on Undo changes. It is never `disabled` either: a click on Save changes does not move the focus in Safari and
 * the macOS app, so an Undo changes that had the focus would drop it to the page as the save starts. While a save runs
 * it is aria-disabled and a press does nothing; after a save that failed what was typed stays until it is pressed.
 */
function undo(): void {
  if (saving.value) return
  reset()
}

function sameServer(a: ServerSettings, b: ServerSettings): boolean {
  return a.host === b.host && a.port === b.port && a.security === b.security
}

/** What a save sends: each value that differs from what is saved, and a new password. */
function changes(values: AccountValues): MailAccountUpdate {
  const now = saved.value
  const changed: MailAccountUpdate = {}
  if (values.displayName !== now.displayName) changed.displayName = values.displayName
  if (values.username !== now.username) changed.username = values.username
  if (values.password !== '') changed.password = values.password
  if (!sameServer(values.imap, now.imap)) changed.imap = values.imap
  if (!sameServer(values.smtp, now.smtp)) changed.smtp = values.smtp
  // An empty address lets Tresso look for the calendar server again.
  if (values.calendarUrl !== now.calendarUrl) changed.calendarUrl = values.calendarUrl

  return changed
}

/**
 * Leaving the page asks before the changes go, as on the other settings pages; the row asks with `confirmLeave` before
 * it closes the form. While a save runs, both wait for it.
 */
const { asking, question, confirmLeave, discard, keep } = useDiscardGuard({ dirty, saving, name: () => props.account.emailAddress })
defineExpose({ confirmLeave })

/** The fields of this form by the path the API names them with: what the API refuses on one of them shows under it. */
const FIELD_PATHS: ReadonlySet<string> = new Set(['displayName', 'username', 'password', 'imap.host', 'imap.port', 'imap.security', 'smtp.host', 'smtp.port', 'smtp.security', 'calendarUrl'])

const NOT_SAVED = 'Your changes were not saved.'

/**
 * After a save that failed, the first field to fix takes focus once the page has drawn its message, so a screen reader
 * reads the field with what is wrong; false when no field has a message.
 */
async function focusFirstInvalid(): Promise<boolean> {
  await nextTick()
  const field = form.value?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? null
  field?.focus()
  return field !== null
}

/**
 * A save that failed. What the API refused on a field of this form shows under that field. What it refused that no field
 * here shows goes in the red line, its message only (never the path the API names it by), next to the fields that show
 * theirs. A failure that refused nothing is the red line, with the server's own words when it gave some. The first field
 * to fix takes the focus; with none, the red line does, so it is read.
 */
async function showFailure(e: unknown): Promise<void> {
  const violations = e instanceof ApiError ? Object.entries(e.violations) : []
  setErrors(Object.fromEntries(violations.filter(([path]) => FIELD_PATHS.has(path))))
  const elsewhere = violations.filter(([path]) => !FIELD_PATHS.has(path)).map(([, text]) => text)
  if (violations.length === 0) {
    error.value = `${NOT_SAVED} ${serverSaid(e) ?? 'Check your connection and save again.'}`
  } else if (elsewhere.length > 0) {
    error.value = `${NOT_SAVED} ${elsewhere.join(' ')}`
  }
  if (!(await focusFirstInvalid())) {
    redLine.value?.focus()
  }
}

async function send(values: AccountValues): Promise<void> {
  const changed = changes(values)
  // Nothing to send: what was typed went back to what is saved while the fields were checked.
  if (Object.keys(changed).length === 0) return
  saving.value = true
  try {
    const account = await accounts.update(props.account.id, changed)
    takeIn(savedValues(account), values)
    message.value = changed.password ? 'Saved. Tresso connects again with the new password.' : 'Saved.'
  } catch (e) {
    // What is saved may have moved while the save ran: it moves under the form now, and what was typed stays.
    takeIn(savedValues(props.account), null)
    await showFailure(e)
  } finally {
    saving.value = false
  }
}

const check = handleSubmit(send, () => void focusFirstInvalid())

/**
 * Save changes waits for a change: until something differs from what is saved, and while a save runs, it is
 * aria-disabled (never `disabled`, so the focus stays on it through a save), and a press (or Enter in a field) does
 * nothing and announces nothing. Each attempt starts without what the last one said, so "Saved." or a red line never
 * stays next to an attempt that went another way.
 */
function submit(): void {
  if (saving.value || !dirty.value) return
  message.value = null
  // The press was on Save changes, which takes the focus when the red line held it.
  dropRedLine(saveButton.value)
  void check()
}
</script>

<template>
  <form ref="form" class="form" novalidate @submit.prevent="submit">
    <DiscardQuestion v-if="asking" v-bind="question" @discard="discard" @keep="keep" />
    <div class="pair">
      <div class="field">
        <FieldLabel name="displayName" tag="label" :for="`${id}-display-name`">Display name</FieldLabel>
        <input
          :id="`${id}-display-name`"
          v-model="displayName"
          maxlength="120"
          :aria-invalid="errors.displayName ? 'true' : undefined"
          :aria-describedby="errors.displayName ? `${id}-display-name-hint ${id}-display-name-error` : `${id}-display-name-hint`"
        />
        <small :id="`${id}-display-name-hint`" class="hint">Recipients see: <bdi>{{ displayName }}</bdi> &lt;<bdi>{{ account.emailAddress }}</bdi>&gt;</small>
        <small v-if="errors.displayName" :id="`${id}-display-name-error`" class="error">{{ errors.displayName }}</small>
      </div>
      <div class="field">
        <FieldLabel name="username" tag="label" :for="`${id}-username`">Username</FieldLabel>
        <input
          :id="`${id}-username`"
          v-model="username"
          autocomplete="off"
          spellcheck="false"
          :aria-invalid="errors.username ? 'true' : undefined"
          :aria-describedby="errors.username ? `${id}-username-error` : undefined"
        />
        <small v-if="errors.username" :id="`${id}-username-error`" class="error">{{ errors.username }}</small>
      </div>
    </div>
    <div class="field">
      <FieldLabel name="password" tag="label" :for="`${id}-password`">New password or app password</FieldLabel>
      <input
        :id="`${id}-password`"
        v-model="password"
        type="password"
        autocomplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        data-form-type="other"
        placeholder="Leave empty to keep the current one"
        :aria-invalid="errors.password ? 'true' : undefined"
        :aria-describedby="errors.password ? `${id}-password-hint ${id}-password-error` : `${id}-password-hint`"
      />
      <small :id="`${id}-password-hint`" class="hint">Stored encrypted and only used to sync and send your mail.</small>
      <small v-if="errors.password" :id="`${id}-password-error`" class="error">{{ errors.password }}</small>
    </div>
    <ServerFields v-model="imap" protocol="imap" title="Incoming mail" :errors="serverErrors(errors, 'imap')" :allow-unencrypted="accounts.allowUnencrypted" />
    <ServerFields v-model="smtp" protocol="smtp" title="Outgoing mail" :errors="serverErrors(errors, 'smtp')" :allow-unencrypted="accounts.allowUnencrypted" />
    <div class="field">
      <FieldLabel name="calendarUrl" tag="label" :for="calendarUrlId">Calendar server (CalDAV)</FieldLabel>
      <p v-if="calendarState" class="calendar-state" :class="account.calendarStatus" role="status">
        <span>{{ calendarState.text }}</span>
        <button v-if="calendarState.found" type="button" class="button button-quiet" @click="calendarUrl = calendarState.found">Use this address</button>
      </p>
      <input
        :id="calendarUrlId"
        v-model="calendarUrl"
        type="url"
        inputmode="url"
        autocomplete="off"
        spellcheck="false"
        placeholder="Found automatically"
        maxlength="2048"
        :aria-invalid="errors.calendarUrl ? 'true' : undefined"
        :aria-describedby="errors.calendarUrl ? `${calendarUrlId}-hint ${calendarUrlId}-error` : `${calendarUrlId}-hint`"
      />
      <small :id="`${calendarUrlId}-hint`" class="hint">Leave empty to let Tresso find it. A new address needs the password again.</small>
      <small v-if="errors.calendarUrl" :id="`${calendarUrlId}-error`" class="error">{{ errors.calendarUrl }}</small>
    </div>

    <p v-if="error" ref="redLine" class="form-error" role="alert" tabindex="-1">{{ error }}</p>
    <p v-if="changedElsewhere" class="elsewhere" role="status">{{ CHANGED_ELSEWHERE }}</p>
    <p v-if="message" class="done" role="status">{{ message }}</p>

    <div class="actions">
      <button
        ref="saveButton"
        type="submit"
        class="button save"
        :class="primary ? 'button-primary' : 'button-quiet'"
        :aria-disabled="saving || !dirty ? 'true' : undefined"
        :aria-busy="saving ? 'true' : undefined"
        :aria-describedby="describedby"
      >
        Save changes
      </button>
      <button ref="undoButton" type="button" class="button button-quiet undo" :aria-disabled="saving ? 'true' : undefined" :aria-describedby="describedby" @click="undo">Undo changes</button>
    </div>
  </form>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 600px) {
  .pair {
    grid-template-columns: minmax(0, 1fr);
  }
}
/*
 * Hints and messages under a field are content text, 13/19 as the server fields' messages: as a <small> they would
 * otherwise shrink below 13px. Weight and colour come from main.css (.field .hint, .field .error). Only the <small>s:
 * the calendar line takes the class "error" in that state and keeps its own size.
 */
small.hint,
small.error {
  font-size: 13px;
  line-height: 19px;
  overflow-wrap: anywhere;
}
.calendar-state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-card);
  background: var(--ground);
  color: var(--ink);
  font-weight: 400;
}
.calendar-state.auth_failed,
.calendar-state.error {
  background: var(--danger-soft);
}
.calendar-state span {
  flex: 1;
  min-width: 200px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
/* Quiet while another form on the page holds the ink: a text button in the ink, as the board's quiet second action. */
.save.button-quiet {
  padding: 0 12px;
  color: var(--ink);
}
/*
 * Save changes and Undo changes while a save runs: aria-disabled (never disabled, so they keep the focus), at the one
 * dim value, and a press does nothing, so neither shows a hover or a press.
 */
.save[aria-disabled='true'],
.undo[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.save.button-primary[aria-disabled='true']:hover {
  background: var(--ink);
}
.save.button-quiet[aria-disabled='true']:hover,
.undo[aria-disabled='true']:hover {
  background: transparent;
}
.save[aria-disabled='true']:active,
.undo[aria-disabled='true']:active {
  transform: none;
}
.done {
  margin: 0;
  color: var(--know);
  font-weight: 500;
}
/* What is saved changed under the user's edits: content text, said once, next to the actions it is about. */
.elsewhere {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--ink);
}
</style>
