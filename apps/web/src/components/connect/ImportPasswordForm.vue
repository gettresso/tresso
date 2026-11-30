<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { guessedServers, type ServerSettings } from '@tresso/core'
import { fieldErrors, manualSchema, serverErrors } from '@/forms/accounts'
import ServerFields from '@/components/ServerFields.vue'
import { domainOf, LIST, passwordGoesTo, passwordLabel, sentenceText, SentenceText } from './importTexts'
import type { ImportRow, PasswordValues } from './useAccountImport'

/**
 * The password form of one row of the list (the AddAccountsList board): the server settings that were found, the
 * username and a password field marked up as a sign-in form, so a password manager offers the entry of this address.
 * "Change settings" (and a row without found settings) shows the servers to change, and then names where the password
 * goes before it is typed. Each new try (`attempt`) starts with an empty password field; a run that opens the row puts
 * the cursor there (`focusPassword`). Each message is tied to its field and is no alert of its own: a check that fails
 * moves the focus to the first field to fix, so it is read there. The address and the server names in its sentences
 * are set apart in a <bdi>, so a right-to-left one keeps its own direction and the words around it stay in place.
 */
const props = defineProps<{ row: ImportRow; settingsShown: boolean; busy: boolean; allowUnencrypted: boolean; attempt: number; focusPassword: boolean }>()
const emit = defineEmits<{ submit: [values: PasswordValues]; showSettings: [] }>()

const start = props.row.servers ?? guessedServers(domainOf(props.row.address))
const imap = ref<ServerSettings>({ ...start.imap })
const smtp = ref<ServerSettings>({ ...start.smtp })
const username = ref(props.row.username)
const password = ref('')
const errors = ref<Record<string, string>>({})
const form = ref<HTMLFormElement | null>(null)
const passwordField = ref<HTMLInputElement | null>(null)

watch(
  () => props.attempt,
  () => {
    password.value = ''
  },
)
onMounted(() => {
  if (props.focusPassword) passwordField.value?.focus()
})

/** The servers are shown to change when asked for, or when none were found. */
const editing = computed(() => props.settingsShown || props.row.servers === null)

/** Once the messages are drawn, the first field to fix takes the focus, so a screen reader reads it with its message. */
async function focusFirstWrong(): Promise<void> {
  await nextTick()
  form.value?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
}

/** The form's own check of what is filled in, by the rules for a new account of this address's domain. */
function check() {
  return manualSchema(domainOf(props.row.address)).safeParse({ imap: imap.value, smtp: smtp.value, username: username.value, password: password.value })
}

/** Whether the last "Check and add" found something to fix. */
const checkFailed = ref(false)

// After a check that found something to fix, each message follows its field: it goes as soon as the field is fixed (and
// comes back if it is broken again), as in an account's server settings. Before that, nothing is said while typing.
watch([imap, smtp, username, password], () => {
  if (!checkFailed.value) return
  const parsed = check()
  errors.value = parsed.success ? {} : fieldErrors(parsed.error)
})

/**
 * "Check and add" is never `disabled`, so the focus stays on it while the list checks, until the list moves it on. While
 * a check runs it is aria-disabled, and a press (a click, Enter or Space on it, Enter in a field) does nothing and
 * announces nothing.
 */
function submit(): void {
  if (props.busy) return
  const parsed = check()
  if (!parsed.success) {
    checkFailed.value = true
    errors.value = fieldErrors(parsed.error)
    // While the found settings are folded away only the password can be changed: anything else to fix shows them, so
    // the field is there to take the focus.
    if (!editing.value && Object.keys(errors.value).some((path) => path !== 'password')) emit('showSettings')
    void focusFirstWrong()
    return
  }
  checkFailed.value = false
  errors.value = {}
  emit('submit', parsed.data)
}
</script>

<template>
  <form ref="form" class="form" :aria-label="sentenceText(passwordLabel(row.address))" novalidate @submit.prevent="submit">
    <div v-if="!editing && row.servers" class="found">
      <span class="found-text">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
        <span
          >Server settings found: <bdi class="mono">{{ row.servers.imap.host }}</bdi>, port {{ row.servers.imap.port }}, and <bdi class="mono">{{ row.servers.smtp.host }}</bdi>, port
          {{ row.servers.smtp.port }}.</span
        >
      </span>
      <button type="button" class="change" @click="emit('showSettings')">{{ LIST.changeSettings }}</button>
    </div>
    <template v-else>
      <ServerFields v-model="imap" protocol="imap" title="Incoming mail" :errors="serverErrors(errors, 'imap')" :allow-unencrypted="allowUnencrypted" />
      <ServerFields v-model="smtp" protocol="smtp" title="Outgoing mail" :errors="serverErrors(errors, 'smtp')" :allow-unencrypted="allowUnencrypted" />
      <p v-if="imap.host && smtp.host" class="goes-to"><SentenceText :parts="passwordGoesTo(imap.host, smtp.host)" /></p>
    </template>
    <div class="fields">
      <div class="field-box">
        <label :for="`bulk-user-${row.id}`" class="field-label">{{ LIST.username }}</label>
        <input
          :id="`bulk-user-${row.id}`"
          v-model="username"
          type="email"
          name="username"
          autocomplete="username"
          spellcheck="false"
          :readonly="!editing"
          class="input"
          :class="{ readonly: !editing }"
          :aria-invalid="errors.username ? 'true' : undefined"
          :aria-describedby="errors.username ? `bulk-user-${row.id}-error` : undefined"
        />
        <small v-if="errors.username" :id="`bulk-user-${row.id}-error`" class="error">{{ errors.username }}</small>
      </div>
      <div class="field-box">
        <label :for="`bulk-password-${row.id}`" class="field-label"><SentenceText :parts="passwordLabel(row.address)" /></label>
        <input
          :id="`bulk-password-${row.id}`"
          ref="passwordField"
          v-model="password"
          type="password"
          name="password"
          autocomplete="current-password"
          maxlength="1024"
          class="input password"
          :aria-invalid="errors.password ? 'true' : undefined"
          :aria-describedby="errors.password ? `bulk-password-${row.id}-error` : undefined"
        />
        <small v-if="errors.password" :id="`bulk-password-${row.id}-error`" class="error">{{ errors.password }}</small>
      </div>
      <button type="submit" class="add" :aria-disabled="busy ? 'true' : undefined" :aria-busy="busy ? 'true' : undefined">{{ LIST.checkAndAdd }}</button>
    </div>
    <span class="note">{{ LIST.passwordNote }}</span>
  </form>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0 0 12px 36px;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--ground);
}
.found {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
}
.found-text {
  display: flex;
  flex: 1 1 300px;
  gap: 8px;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink);
}
.found-text svg {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--know);
}
.mono {
  font: 400 12px var(--font-mono);
}
.change {
  padding: 0;
  border: 0;
  background: none;
  color: var(--focus);
  font: 600 13px var(--font-ui);
  cursor: pointer;
}
.change:hover {
  text-decoration: underline;
}
.fields {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 10px;
}
.field-box {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.field-label {
  font-size: 13px;
  font-weight: 600;
}
.input {
  box-sizing: border-box;
  height: 38px;
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  background: var(--paper);
  color: var(--ink);
  font: 400 14px var(--font-ui);
  outline: 0;
}
.input.readonly {
  background: var(--ground);
  color: var(--ink);
}
.input:focus-visible {
  border: 2px solid var(--focus);
}
.add {
  height: 38px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--radius-control);
  background: var(--ink);
  color: var(--paper);
  font: 600 13px var(--font-ui);
  white-space: nowrap;
  cursor: pointer;
}
/*
 * Check and add while a check runs: aria-disabled (never disabled, so it keeps the focus), dimmed, and a press does
 * nothing. It has no hover or press effect of its own, so only the cursor changes besides the dim.
 */
.add[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.goes-to {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink);
}
.note {
  font-size: 12px;
  line-height: 17px;
  color: var(--ink-2);
}
/* The username and password messages read as the server fields' messages next to them: 13/19, 500, danger. */
.error {
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--danger);
  overflow-wrap: anywhere;
}
</style>
