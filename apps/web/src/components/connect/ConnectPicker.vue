<script setup lang="ts">
import { computed } from 'vue'
import { oauthProviderFor, type MailServiceProvider, type OAuthProviderId } from '@tresso/core'
import AppIcon from '@/components/AppIcon.vue'
import ProviderMark from '@/components/ProviderMark.vue'
import { markKind, PICKER_ORDER, PROVIDERS, WHATSAPP_CARD, type ProviderChoice } from './providers'

/**
 * Step "Choose your email provider" (the picker states of the ConnectFlow board): every provider Tresso knows as one
 * list, one row each with the provider's mark, its name and one note, and setting up any other server by hand.
 * `whatsapp` adds the WhatsApp row (the desktop app on macOS, once WhatsApp is turned on); nothing of it shows
 * otherwise.
 *
 * A provider that signs in on its own page while this server cannot sign in with it stays in the list, drawn faded and
 * not offered (aria-disabled, a press does nothing), with one line that says why.
 */
const props = defineProps<{ address: string | null; signInProviders: OAuthProviderId[]; whatsapp?: boolean }>()
const emit = defineEmits<{ pick: [choice: ProviderChoice]; otherAddress: []; whatsapp: [] }>()

const LIMITED_ID = 'connect-picker-limited'

function available(choice: ProviderChoice): boolean {
  if (choice === 'exchange' || choice === 'manual') return true
  const oauth = oauthProviderFor(choice as MailServiceProvider)
  return oauth === null || props.signInProviders.includes(oauth)
}

/**
 * The companies whose sign-in this server does not offer (the operator did not set it up, or the list could not be
 * loaded), each once and in the list's order: Google, Microsoft.
 */
const unavailableCompanies = computed(() => [...new Set(PICKER_ORDER.filter((choice) => !available(choice)).map((choice) => PROVIDERS[choice].company))])
/** Names exactly the companies that are missing. */
const limitedReason = computed(() =>
  unavailableCompanies.value.length === 0 ? '' : `Sign-in with ${unavailableCompanies.value.join(' or ')} is not available right now. You can still connect with a password.`,
)

function pick(choice: ProviderChoice): void {
  if (!available(choice)) return
  emit('pick', choice)
}
</script>

<template>
  <div class="cf-heading">
    <h1 id="connect-title" tabindex="-1">Choose your email provider</h1>
    <p class="cf-lead">
      <template v-if="address">We could not tell who handles mail for {{ address }}.</template>
      <template v-else>Pick your provider below, or enter the server settings yourself.</template>
    </p>
  </div>
  <ul class="choices" role="list">
    <li v-for="choice in PICKER_ORDER" :key="choice">
      <button
        type="button"
        class="choice"
        :aria-disabled="available(choice) ? undefined : 'true'"
        :aria-describedby="available(choice) ? undefined : LIMITED_ID"
        @click="pick(choice)"
      >
        <ProviderMark :kind="markKind(choice)" />
        <span class="choice-text">
          <span class="choice-name">{{ PROVIDERS[choice].name }}</span>
          <span class="choice-note">{{ PROVIDERS[choice].note }}</span>
        </span>
        <AppIcon class="choice-go" name="next" :size="16" />
      </button>
    </li>
    <li v-if="whatsapp">
      <button type="button" class="choice" @click="emit('whatsapp')">
        <ProviderMark kind="whatsapp" />
        <span class="choice-text">
          <span class="choice-name">{{ WHATSAPP_CARD.name }}</span>
          <span class="choice-note">{{ WHATSAPP_CARD.note }}</span>
        </span>
        <AppIcon class="choice-go" name="next" :size="16" />
      </button>
    </li>
  </ul>
  <p v-if="limitedReason" :id="LIMITED_ID" class="cf-info">{{ limitedReason }}</p>
  <div class="cf-footer">
    <button type="button" class="button button-quiet" @click="emit('otherAddress')">Use another email address</button>
  </div>
</template>

<style scoped>
/* One card of rows, as the board draws the list: a hairline round it and between the rows. */
.choices {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border-radius: 16px;
  box-shadow: inset 0 0 0 1px var(--line);
  list-style: none;
}
.choices li + li {
  border-top: 1px solid var(--line);
}
/* The whole row is the button. */
.choice {
  display: flex;
  align-items: center;
  gap: 12px;
  box-sizing: border-box;
  width: 100%;
  padding: 10px 14px;
  border: 0;
  background: transparent;
  color: var(--ink);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--motion-fast) ease;
}
.choice:hover:not([aria-disabled='true']),
.choice:focus-visible {
  background: var(--ground);
}
/* Inside the card, so the ring is not cut by its rounded edge. */
.choice:focus-visible {
  outline-offset: -2px;
}
.choice[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.choice-text {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.choice-name {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}
.choice-note {
  color: var(--ink-2);
  font-size: 13px;
  line-height: 19px;
}
.choice-go {
  flex-shrink: 0;
  color: var(--ink-2);
}
@media (prefers-reduced-motion: reduce) {
  .choice {
    transition: none;
  }
}
</style>
