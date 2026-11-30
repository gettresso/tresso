<script setup lang="ts">
import FieldLabel from '@/forms/FieldLabel.vue'
import { computed, useId } from 'vue'
import { defaultPort, type ConnectionSecurity, type ServerSettings } from '@tresso/core'

const props = defineProps<{
  protocol: 'imap' | 'smtp'
  title: string
  /**
   * Validation messages by field: host, port, security. Each one describes its field (aria-describedby) and is no alert
   * of its own: the form moves focus to the first field to fix, so it is read there.
   */
  errors?: Record<string, string>
  /**
   * Whether this server accepts unencrypted connections (MAIL_ALLOW_UNSAFE_SERVERS, local test servers only). Without
   * it "None" is offered only for a server that has it already, so its settings still show what they are.
   */
  allowUnencrypted?: boolean
  /** A short word next to the title about how checking this server went, such as "No answer". */
  status?: { label: string; tone: 'danger' | 'neutral' } | null
  /** Marks the server and port as the part that failed. */
  failed?: boolean
  /**
   * The row as the 520px connect dialog draws it (ConnectFlow board, manual step): server flexible, port 84 and
   * security 128 in one row, and the messages under the whole row so the narrow columns do not clip them. In a
   * container narrower than a phone it stacks as the default layout does.
   */
  compact?: boolean
}>()
const settings = defineModel<ServerSettings>({ required: true })
const id = useId()

type Field = 'host' | 'port' | 'security'
const FIELDS: readonly Field[] = ['host', 'port', 'security']

function errorId(field: Field): string {
  return `${id}-${field}-error`
}

/** The fields that have a message, in the order of the row. */
const messages = computed(() =>
  FIELDS.flatMap((field) => {
    const text = props.errors?.[field]
    return text ? [{ field, text }] : []
  }),
)

function setSecurity(security: ConnectionSecurity): void {
  const usual = [defaultPort(props.protocol, 'tls'), defaultPort(props.protocol, 'starttls')]
  // Follow the port along when it still is one of the usual ones.
  const port = usual.includes(settings.value.port) ? defaultPort(props.protocol, security) : settings.value.port
  settings.value = { ...settings.value, security, port }
}
</script>

<template>
  <fieldset class="server" :class="{ compact }">
    <legend>
      <span>{{ title }} ({{ protocol.toUpperCase() }})</span>
      <span v-if="status" class="status" :class="status.tone">{{ status.label }}</span>
    </legend>
    <!-- The container the compact row measures; a plain div, since engines differ on containment on a fieldset. -->
    <div class="body">
      <div class="row">
        <div class="field host">
          <FieldLabel :name="`${protocol}.host`" tag="label" :for="`${id}-host`">Server</FieldLabel>
          <input
            :id="`${id}-host`"
            class="mono"
            :value="settings.host"
            autocomplete="off"
            spellcheck="false"
            required
            :aria-invalid="errors?.host || failed ? 'true' : undefined"
            :aria-describedby="errors?.host ? errorId('host') : undefined"
            @input="settings = { ...settings, host: ($event.target as HTMLInputElement).value.trim() }"
          />
          <small v-if="errors?.host && !compact" :id="errorId('host')" class="error">{{ errors.host }}</small>
        </div>
        <div class="field port">
          <FieldLabel :name="`${protocol}.port`" tag="label" :for="`${id}-port`">Port</FieldLabel>
          <input
            :id="`${id}-port`"
            class="mono"
            :value="settings.port"
            type="number"
            min="1"
            max="65535"
            required
            :aria-invalid="errors?.port || failed ? 'true' : undefined"
            :aria-describedby="errors?.port ? errorId('port') : undefined"
            @input="settings = { ...settings, port: Number(($event.target as HTMLInputElement).value) }"
          />
          <small v-if="errors?.port && !compact" :id="errorId('port')" class="error">{{ errors.port }}</small>
        </div>
        <div class="field security">
          <FieldLabel :name="`${protocol}.security`" tag="label" :for="`${id}-security`">Security</FieldLabel>
          <select
            :id="`${id}-security`"
            :value="settings.security"
            :aria-invalid="errors?.security ? 'true' : undefined"
            :aria-describedby="errors?.security ? errorId('security') : undefined"
            @change="setSecurity(($event.target as HTMLSelectElement).value as ConnectionSecurity)"
          >
            <option value="tls">SSL/TLS</option>
            <option value="starttls">STARTTLS</option>
            <option v-if="allowUnencrypted || settings.security === 'none'" value="none">None (not recommended)</option>
          </select>
          <small v-if="errors?.security && !compact" :id="errorId('security')" class="error">{{ errors.security }}</small>
        </div>
      </div>
      <div v-if="compact && messages.length > 0" class="messages">
        <small v-for="message in messages" :id="errorId(message.field)" :key="message.field" class="error">{{ message.text }}</small>
      </div>
    </div>
  </fieldset>
</template>

<style scoped>
.server {
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
legend {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 0 0 8px;
  font-weight: 600;
}
.status {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}
.status.danger {
  background: var(--danger-soft);
  color: var(--danger);
}
.status.neutral {
  background: var(--ground);
  color: var(--ink-2);
}
.mono {
  font-family: var(--font-mono) !important;
}
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 96px 168px;
  gap: 12px;
}
@media (max-width: 600px) {
  .row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .host {
    grid-column: 1 / -1;
  }
}
/* A security setting the form refused is marked like an input (main.css marks only inputs). */
.field select[aria-invalid='true'] {
  border-color: var(--danger);
}

/*
 * Compact (the connect dialog, ConnectFlow board): the div around the row and its messages is the container the row
 * measures, so the row follows the dialog's width and not the window's. Each label points at its own control.
 */
.compact .body {
  container: server-fields / inline-size;
}
.compact legend {
  padding-bottom: 6px;
}
.compact .row {
  grid-template-columns: minmax(0, 1fr) 84px 128px;
  gap: 8px;
}
.compact .host {
  grid-column: auto;
}
.messages {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 6px;
}
/*
 * Every message, under its field or under the compact row, is content text at 13/19. Under its field it is a <small>,
 * which would otherwise shrink below the field's 13px.
 */
.error {
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--danger);
  overflow-wrap: anywhere;
}
/* Narrower than a phone: stacked as the default layout stacks, the server on a line of its own. */
@container server-fields (max-width: 420px) {
  .compact .row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .compact .host {
    grid-column: 1 / -1;
  }
}
</style>
