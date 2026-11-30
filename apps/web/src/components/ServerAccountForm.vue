<script setup lang="ts">
import FieldLabel from '@/forms/FieldLabel.vue'
import { provideRequiredFields } from '@/forms/required'
import { computed, nextTick, ref, useId, watch, type WritableComputedRef } from 'vue'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import { foundCalendarUrl, type MailAccount, type MailAccountUpdate, type ServerSettings } from '@tresso/core'
import { ApiError, serverSaid } from '@/api/errors'
import { accountSchema, serverErrors, type AccountValues } from '@/forms/accounts'
import { useAccountsStore } from '@/stores/accounts'
import ServerFields from '@/components/ServerFields.vue'

/**
 * The name, password and servers of an IMAP account, and the address of its calendars. Each message is tied to its
 * field and is no alert of its own: after a save that failed, the first field to fix takes focus, so it is read there.
 * A failure no field can show is the red line, the form's one alert.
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
  }>(),
  { primary: true },
)

provideRequiredFields(accountSchema)

const accounts = useAccountsStore()
const saving = ref(false)
const message = ref<string | null>(null)
const error = ref<string | null>(null)
const form = ref<HTMLFormElement | null>(null)
const redLine = ref<HTMLElement | null>(null)
const id = useId()

function initialValues(): AccountValues {
  return {
    displayName: props.account.displayName,
    username: props.servers.username,
    password: '',
    imap: { ...props.servers.imap },
    smtp: { ...props.servers.smtp },
    calendarUrl: props.account.calendarUrl ?? '',
  }
}

const { defineField, handleSubmit, errors, resetForm, setErrors } = useForm<AccountValues>({
  validationSchema: toTypedSchema(accountSchema),
  initialValues: initialValues(),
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

function reset(): void {
  resetForm({ values: initialValues() })
}
watch(() => props.account, reset)

/**
 * A press on Undo changes. It is never `disabled` either: a click on Save changes does not move the focus in Safari and
 * the macOS app, so an Undo changes that had the focus would drop it to the page as the save starts. While a save runs
 * it is aria-disabled and a press does nothing; the account the page hands in once the save worked still resets the
 * form (the watch above), and after a save that failed what was typed stays until Undo changes is pressed again.
 */
function undo(): void {
  if (saving.value) return
  reset()
}

function changes(values: AccountValues): MailAccountUpdate {
  const changed: MailAccountUpdate = {}
  if (values.displayName !== props.account.displayName) changed.displayName = values.displayName
  if (values.username !== props.servers.username) changed.username = values.username
  if (values.password !== '') changed.password = values.password
  if (JSON.stringify(values.imap) !== JSON.stringify(props.servers.imap)) changed.imap = values.imap
  if (JSON.stringify(values.smtp) !== JSON.stringify(props.servers.smtp)) changed.smtp = values.smtp
  // An empty address lets Tresso look for the calendar server again.
  if (values.calendarUrl !== (props.account.calendarUrl ?? '')) changed.calendarUrl = values.calendarUrl

  return changed
}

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
  if (Object.keys(changed).length === 0) {
    message.value = 'Nothing changed.'
    return
  }
  saving.value = true
  try {
    await accounts.update(props.account.id, changed)
    message.value = changed.password ? 'Saved. Tresso connects again with the new password.' : 'Saved.'
  } catch (e) {
    await showFailure(e)
  } finally {
    saving.value = false
  }
}

const check = handleSubmit(send, () => void focusFirstInvalid())

/**
 * Save changes is never `disabled`, so the focus stays on it through a save; while a save runs it is aria-disabled, and
 * a press (or Enter in a field) does nothing and announces nothing. Each attempt starts without what the last one said,
 * so "Saved." or a red line never stays next to an attempt that went another way.
 */
function submit(): void {
  if (saving.value) return
  message.value = null
  error.value = null
  void check()
}
</script>

<template>
  <form ref="form" class="form" novalidate @submit.prevent="submit">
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
        <small :id="`${id}-display-name-hint`" class="hint">Recipients see: {{ displayName }} &lt;{{ account.emailAddress }}&gt;</small>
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
    <p v-if="message" class="done" role="status">{{ message }}</p>

    <div class="actions">
      <button type="submit" class="button save" :class="primary ? 'button-primary' : 'button-quiet'" :aria-disabled="saving ? 'true' : undefined" :aria-busy="saving ? 'true' : undefined">Save changes</button>
      <button type="button" class="button button-quiet undo" :aria-disabled="saving ? 'true' : undefined" @click="undo">Undo changes</button>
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
</style>
