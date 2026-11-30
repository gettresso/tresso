<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'
import type { MailAccountCheck, MailCheckStatus, ServerSettings } from '@tresso/core'
import { serverErrors } from '@/forms/accounts'
import AppIcon from '@/components/AppIcon.vue'
import ServerFields from '@/components/ServerFields.vue'

/**
 * Step "Set up manually": incoming and outgoing server, then the sign-in. After a failed check the side that failed is
 * marked on the form (its server and port turn red, or the password for a refused sign-in) and one banner says the
 * rest, with the server's own words under it when the check brought some.
 */
const props = defineProps<{
  /** The address once valid. */
  address: string | null
  /** The user chose to set up by hand without typing an address first: it is asked for here. */
  askAddress: boolean
  lead: string
  /** Shown above the form: the provider usually signs in through its own page, which this server does not offer. */
  note: string | null
  /** Validation messages by field path: emailAddress, imap.host, smtp.port, username, password. */
  errors: Record<string, string>
  check: MailAccountCheck | null
  formError: string | null
  allowUnencrypted: boolean
  busy: boolean
}>()
const imap = defineModel<ServerSettings>('imap', { required: true })
const smtp = defineModel<ServerSettings>('smtp', { required: true })
const username = defineModel<string>('username', { required: true })
const password = defineModel<string>('password', { required: true })
const email = defineModel<string>('email', { required: true })
const emit = defineEmits<{ back: []; connect: [] }>()
const id = useId()
const form = ref<HTMLFormElement | null>(null)

type Failure = Exclude<MailCheckStatus, 'ok' | 'not_checked'>

/** The server that failed the check, and how; null when none did. Incoming is checked first. */
const failure = computed<{ side: 'imap' | 'smtp'; status: Failure } | null>(() => {
  const check = props.check
  if (check === null) return null
  if (check.imap !== 'ok' && check.imap !== 'not_checked') return { side: 'imap', status: check.imap }
  if (check.smtp !== 'ok' && check.smtp !== 'not_checked') return { side: 'smtp', status: check.smtp }
  return null
})

/** A refused incoming sign-in shows at the password; every other failure of the check gets the banner. */
const banner = computed<{ title: string; text: string } | null>(() => {
  const found = failure.value
  if (found === null || (found.side === 'imap' && found.status === 'auth_failed')) return null
  const server = found.side === 'imap' ? imap.value : smtp.value
  const notChecked = found.side === 'imap' ? ' Outgoing mail was not checked yet.' : ''
  switch (found.status) {
    case 'unreachable':
      return { title: `We could not reach ${server.host}`, text: `The server did not answer on port ${server.port}, so check the server name and the port.${notChecked}` }
    case 'certificate':
      return {
        title: `The security certificate of ${server.host} could not be verified`,
        text: `Tresso only connects when the certificate is valid for the server name, so check the name.${notChecked}`,
      }
    case 'blocked':
      return {
        title: `Tresso may not connect to ${server.host}`,
        text: `This server is on a private network or the connection is not encrypted, so use its public name with SSL/TLS or STARTTLS.${notChecked}`,
      }
    case 'failed':
      return { title: `${server.host} did not answer like a mail server`, text: `Check the server name, the port and the security setting.${notChecked}` }
    case 'auth_failed':
      return { title: 'The outgoing mail server did not accept this username or password', text: `Incoming mail works with them, but ${server.host} refused them.` }
  }
  return null
})

/** The server's own words, only when the check brought some and the banner explains them. */
const detail = computed(() => (banner.value !== null && props.check?.detail ? props.check.detail : null))

/** The side whose server and port turn red: a refused sign-in is about the credentials, not the server. */
const failedSide = computed(() => (failure.value !== null && failure.value.status !== 'auth_failed' ? failure.value.side : null))
const passwordError = computed(() => props.errors.password ?? (failure.value?.side === 'imap' && failure.value.status === 'auth_failed' ? 'The mail server did not accept this username or password.' : null))

/** After a check or a validation that failed, the first field to fix takes focus, so typing goes straight there. */
function focusFirstWrong(): void {
  form.value?.querySelector<HTMLElement>('input[aria-invalid="true"], select[aria-invalid="true"]')?.focus()
}

// The dialog focuses the heading of every step it shows (one tick after the step changed); a step that comes back with
// something to fix then hands focus on to that field.
onMounted(async () => {
  await nextTick()
  focusFirstWrong()
})
watch([() => props.errors, () => props.check], () => focusFirstWrong(), { flush: 'post' })
</script>

<template>
  <form ref="form" class="cf-form" novalidate @submit.prevent="emit('connect')">
    <div class="cf-heading">
      <h1 id="connect-title" tabindex="-1">Set up manually</h1>
      <p class="cf-lead">{{ lead }}</p>
    </div>
    <p v-if="note" class="cf-info">{{ note }}</p>
    <div v-if="banner || formError" class="cf-danger-row lines" role="alert">
      <AppIcon name="error" :size="16" />
      <span>
        <template v-if="banner">
          <span class="banner-title">{{ banner.title }}</span>
          <span class="banner-text">{{ banner.text }}</span>
          <span v-if="detail" class="cf-technical">{{ detail }}</span>
        </template>
        <span v-if="formError" class="banner-text">{{ formError }}</span>
      </span>
    </div>
    <div v-if="askAddress" class="cf-field">
      <label :for="`${id}-email`" class="cf-label">Email address</label>
      <input
        :id="`${id}-email`"
        v-model="email"
        type="email"
        autocomplete="email"
        placeholder="you@example.com"
        maxlength="320"
        :aria-invalid="errors.emailAddress ? 'true' : undefined"
        :aria-describedby="errors.emailAddress ? `${id}-email-error` : undefined"
      />
      <span v-if="errors.emailAddress" :id="`${id}-email-error`" class="cf-error" role="alert">{{ errors.emailAddress }}</span>
    </div>
    <div class="servers">
      <ServerFields v-model="imap" protocol="imap" title="Incoming mail" :errors="serverErrors(errors, 'imap')" :allow-unencrypted="allowUnencrypted" :failed="failedSide === 'imap'" />
      <ServerFields v-model="smtp" protocol="smtp" title="Outgoing mail" :errors="serverErrors(errors, 'smtp')" :allow-unencrypted="allowUnencrypted" :failed="failedSide === 'smtp'" />
    </div>
    <fieldset class="sign-in">
      <legend>Sign in</legend>
      <div class="pair">
        <label class="field">
          <span>Username</span>
          <input
            v-model="username"
            autocomplete="off"
            spellcheck="false"
            maxlength="320"
            :aria-invalid="errors.username ? 'true' : undefined"
            :aria-describedby="errors.username ? `${id}-username-error` : undefined"
          />
        </label>
        <label class="field">
          <span>Password</span>
          <input
            v-model="password"
            type="password"
            autocomplete="off"
            data-1p-ignore
            data-lpignore="true"
            maxlength="1024"
            :aria-invalid="passwordError ? 'true' : undefined"
            :aria-describedby="passwordError ? `${id}-password-error` : undefined"
          />
        </label>
      </div>
      <span v-if="errors.username" :id="`${id}-username-error`" class="cf-error" role="alert">{{ errors.username }}</span>
      <span v-if="passwordError" :id="`${id}-password-error`" class="cf-error" role="alert">{{ passwordError }}</span>
    </fieldset>
    <div class="cf-footer">
      <button type="submit" class="button button-primary" :disabled="busy">Connect</button>
    </div>
  </form>
</template>

<style scoped>
/* The banner holds a title, a sentence and maybe the server's words: the icon stays at the first line. */
.lines {
  align-items: flex-start;
  padding-block: 12px;
}
.lines > svg {
  margin-top: 2px;
}
.lines > span {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.banner-title {
  color: var(--ink);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}
.banner-text {
  color: var(--ink);
  font-weight: 400;
}
.servers {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.servers :deep(legend),
.sign-in legend {
  padding: 0 0 6px;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}
/* A message under a server field is the board's field error. */
.servers :deep(.field .error) {
  font-size: 13px;
  font-weight: 500;
  line-height: 19px;
}
/*
 * In the 520px dialog the board draws server, port and security as 1fr, 84px and 128px, each label over its input and
 * any message under the whole row, so a message never squeezes into the narrow port column. The labels step aside
 * (display: contents) so their parts sit in the row's grid; they still label their inputs. Narrow windows keep the
 * server fields' own stacked layout.
 */
@media (min-width: 601px) {
  .servers :deep(.row) {
    grid-template-columns: minmax(0, 1fr) 84px 128px;
    column-gap: 8px;
    row-gap: 0;
  }
  .servers :deep(.row > .field) {
    display: contents;
  }
  .servers :deep(.row .field-label) {
    grid-row: 1;
    margin-bottom: 4px;
  }
  .servers :deep(.row input),
  .servers :deep(.row select) {
    grid-row: 2;
  }
  .servers :deep(.host > *) {
    grid-column: 1;
  }
  .servers :deep(.port > *) {
    grid-column: 2;
  }
  .servers :deep(.security > *) {
    grid-column: 3;
  }
  .servers :deep(.row .error) {
    grid-column: 1 / -1;
    margin-top: 6px;
  }
  .servers :deep(.host .error) {
    grid-row: 3;
  }
  .servers :deep(.port .error) {
    grid-row: 4;
  }
  .servers :deep(.security .error) {
    grid-row: 5;
  }
}
.sign-in {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 600px) {
  .pair {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
