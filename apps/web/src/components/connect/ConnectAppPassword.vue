<script setup lang="ts">
import { nextTick, onMounted, ref, useId } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { APP_PASSWORD_GUIDES, PROVIDERS } from './providers'

/**
 * Step "Connect iCloud Mail (or Yahoo Mail) with an app password": how to make one, a button to the provider's own
 * page, and the field to paste it in. The dialog (ConnectMailDialog.vue) checks and creates the account; this step
 * shows what it reports: an empty or refused password under the field, any other failure as one red row.
 *
 * Security: the app password is a password for the provider, not for Tresso. The field stays a password field and
 * asks password managers not to fill or save it (as the Tresso password); the markup can only ask. The page
 * the button opens comes from the fixed guide in providers.ts, never from what the user typed; the dialog opens it.
 */
const props = defineProps<{
  provider: 'icloud' | 'yahoo'
  /** The address once valid, for the field's label. */
  address: string | null
  /** The user chose the provider without typing an address first: it is asked for here. */
  askAddress: boolean
  /** Problems to show: `refused` when the provider did not accept the password. */
  passwordError: 'refused' | 'empty' | null
  emailError: string | null
  /** A failure of the whole step, in one plain sentence of the dialog's own. */
  formError: string | null
  /** The mail server's own words from a failed check, when it gave some: shown under the sentence, in small type. */
  formDetail: string | null
  busy: boolean
}>()
const password = defineModel<string>('password', { required: true })
const email = defineModel<string>('email', { required: true })
const emit = defineEmits<{ open: [url: string]; back: []; connect: [] }>()
const id = useId()

const guide = APP_PASSWORD_GUIDES[props.provider]
const company = PROVIDERS[props.provider].company
const form = ref<HTMLFormElement | null>(null)

// The dialog focuses the heading of every step it shows (one tick after the step changed). When the step comes back
// from a check with something to fix (a refused password, an address the server did not take), focus moves on to
// that field, so a screen reader reads its error and typing goes straight there. With no field to fix (the server was
// not reached, the request failed) it moves to the failure row, so that is read in full.
onMounted(async () => {
  await nextTick()
  const target = form.value?.querySelector<HTMLElement>('input[aria-invalid="true"]') ?? form.value?.querySelector<HTMLElement>('.cf-danger-row')
  target?.focus()
})
</script>

<template>
  <form ref="form" class="cf-form" novalidate @submit.prevent="emit('connect')">
    <div class="cf-heading">
      <h1 id="connect-title" tabindex="-1">Connect {{ guide.full }} with an app password</h1>
      <p class="cf-lead">{{ guide.why }}</p>
    </div>
    <ol class="steps">
      <li v-for="(text, index) in guide.steps" :key="text">
        <span class="number" aria-hidden="true">{{ index + 1 }}</span>
        <span class="cf-body">{{ text }}</span>
      </li>
    </ol>
    <button type="button" class="button cf-small open" @click="emit('open', guide.url)">
      Open {{ guide.site }}
      <AppIcon name="external" :size="14" />
    </button>
    <div v-if="formError" class="cf-danger-row top" role="alert" tabindex="-1">
      <AppIcon class="row-icon" name="error" :size="16" />
      <span class="row-lines">
        <span>{{ formError }}</span>
        <span v-if="formDetail" class="cf-technical">{{ formDetail }}</span>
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
        :aria-invalid="emailError ? 'true' : undefined"
        :aria-describedby="emailError ? `${id}-email-note` : undefined"
      />
      <span v-if="emailError" :id="`${id}-email-note`" class="cf-error" role="alert">{{ emailError }}</span>
    </div>
    <div class="cf-field">
      <label :for="`${id}-password`" class="cf-label">App password for {{ address ?? 'this address' }}</label>
      <input
        :id="`${id}-password`"
        v-model="password"
        class="mono"
        type="password"
        autocomplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        data-form-type="other"
        spellcheck="false"
        :placeholder="guide.format"
        :aria-invalid="passwordError ? 'true' : undefined"
        :aria-describedby="`${id}-note`"
      />
      <!-- A refused password comes back from the check: the field takes focus and reads it, so no second alert. -->
      <span v-if="passwordError === 'refused'" :id="`${id}-note`" class="cf-error"
        >{{ company }} did not accept this password. Check that you copied all of it, or make a new one.</span
      >
      <span v-else-if="passwordError === 'empty'" :id="`${id}-note`" class="cf-error" role="alert">Paste the app password you made at {{ company }}.</span>
      <span v-else :id="`${id}-note`" class="cf-hint">{{ guide.needs }}</span>
    </div>
    <div class="cf-footer">
      <button type="submit" class="button button-primary" :disabled="busy">Connect</button>
    </div>
  </form>
</template>

<style scoped>
.steps {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.steps li {
  display: flex;
  align-items: baseline;
  gap: 12px;
}
.number {
  flex: 0 0 16px;
  color: var(--ink-2);
  font: 500 13px var(--font-mono);
}
.open {
  align-self: flex-start;
}
/* In line with the first line of the row. */
.row-icon {
  margin-top: 2px;
}
/* The sentence, and the server's own words under it. */
.row-lines {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
</style>
