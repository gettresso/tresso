<script setup lang="ts">
import { useId } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { APP_PASSWORD_GUIDES, PROVIDERS } from './providers'

/**
 * Step "Connect iCloud Mail (or Yahoo Mail) with an app password": how to make one, a button to the provider's own
 * page, and the field to paste it in. The dialog (ConnectMailDialog.vue) checks and creates the account; this step
 * shows what it reports: an empty or refused password under the field, any other failure as one red row.
 *
 * Security: the app password is a password for the provider, not for Tresso. The field stays a password field, but
 * asks browsers and password managers not to fill or save it, so it is never stored as the Tresso password. The page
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
  formError: string | null
  busy: boolean
}>()
const password = defineModel<string>('password', { required: true })
const email = defineModel<string>('email', { required: true })
const emit = defineEmits<{ open: [url: string]; back: []; connect: [] }>()
const id = useId()

const guide = APP_PASSWORD_GUIDES[props.provider]
const company = PROVIDERS[props.provider].company
</script>

<template>
  <form class="cf-form" novalidate @submit.prevent="emit('connect')">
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
    <div v-if="formError" class="cf-danger-row" role="alert">
      <AppIcon name="error" :size="16" />
      <span>{{ formError }}</span>
    </div>
    <label v-if="askAddress" class="cf-field">
      <span class="cf-label">Email address</span>
      <input
        v-model="email"
        type="email"
        autocomplete="email"
        placeholder="you@example.com"
        maxlength="320"
        :aria-invalid="emailError ? 'true' : undefined"
        :aria-describedby="emailError ? `${id}-email-note` : undefined"
      />
      <span v-if="emailError" :id="`${id}-email-note`" class="cf-error" role="alert">{{ emailError }}</span>
    </label>
    <label class="cf-field">
      <span class="cf-label">App password for {{ address ?? 'this address' }}</span>
      <input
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
      <span v-if="passwordError === 'refused'" :id="`${id}-note`" class="cf-error" role="alert"
        >{{ company }} did not accept this password. Check that you copied all of it, or make a new one.</span
      >
      <span v-else-if="passwordError === 'empty'" :id="`${id}-note`" class="cf-error" role="alert">Paste the app password you made at {{ company }}.</span>
      <span v-else :id="`${id}-note`" class="cf-hint">{{ guide.needs }}</span>
    </label>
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
</style>
