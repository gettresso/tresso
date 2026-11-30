<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import type { NotificationChannel, NotificationSettings } from '@tresso/core'
import { ApiError, errorMessage } from '@/api/errors'
import { mailNotificationPatch, mailNotificationSchema, mailNotificationValues, type MailNotificationValues } from '@/forms/notifications'
import { isDesktop } from '@/platform/desktop'
import { currentSubscription, disableWebPush, enableWebPush, webPushSupported } from '@/platform/webPush'
import { useAuthStore } from '@/stores/auth'
import AppIcon from '@/components/AppIcon.vue'
import AttentionRow from '@/components/AttentionRow.vue'
import ListRow from '@/components/ListRow.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'

type Channel = { value: NotificationChannel; icon: 'phone' | 'monitor' | 'mail'; label: () => string; hint: string }

/** The desktop app names its own channel after the computer it runs on; the label is read when the page draws. */
const CHANNELS: Channel[] = [
  { value: 'phone', icon: 'phone', label: () => 'Phone', hint: 'The Tresso app on your phone.' },
  { value: 'desktop', icon: 'monitor', label: () => (isDesktop ? 'This computer and browsers' : 'Desktop app and browsers'), hint: 'Browsers where notifications are on.' },
  { value: 'email', icon: 'mail', label: () => 'Email', hint: 'A message to your notification address.' },
]

const NOT_SAVED = 'Your changes were not saved. Check your connection and save again.'
const BLOCKED = 'Your browser blocks notifications for Tresso. Allow them in the browser settings.'

const auth = useAuthStore()

const loading = ref(true)
const loadFailed = ref(false)
const saving = ref(false)
const message = ref('')
const saveError = ref<string | null>(null)

const { defineField, handleSubmit, values, resetForm, setErrors, setFieldValue } = useForm<MailNotificationValues>({
  validationSchema: toTypedSchema(mailNotificationSchema),
  initialValues: { channels: [], holdInMeetings: true, previews: true },
})
const [holdInMeetings] = defineField('holdInMeetings')
const [previews] = defineField('previews')
const channels = computed(() => values.channels ?? [])

/** What the server has now: Save is only on while the switches say something else. */
const saved = ref<MailNotificationValues | null>(null)

const changed = computed(() => {
  const now = saved.value
  if (now === null) return false
  const picked = channels.value
  return (
    picked.length !== now.channels.length ||
    picked.some((channel) => !now.channels.includes(channel)) ||
    values.holdInMeetings !== now.holdInMeetings ||
    values.previews !== now.previews
  )
})
const canSave = computed(() => changed.value && !saving.value)

function applySaved(settings: NotificationSettings): void {
  const next = mailNotificationValues(settings)
  saved.value = { ...next, channels: [...next.channels] }
  resetForm({ values: next })
}

function setChannel(channel: NotificationChannel, on: boolean): void {
  const others = channels.value.filter((c) => c !== channel)
  setFieldValue('channels', on ? [...others, channel] : others)
  edited()
}

/** A change after a save makes the earlier "Saved." stale. */
function edited(): void {
  message.value = ''
}

const submit = handleSubmit(async (current) => {
  saveError.value = null
  message.value = ''
  try {
    applySaved(await auth.send<NotificationSettings>('PATCH', '/api/v1/notification-settings', mailNotificationPatch(current)))
    message.value = current.channels.length === 0 ? 'Saved. New mail no longer notifies you.' : 'Saved.'
  } catch (e) {
    // A refusal the server explained says why; anything else (no connection, a server fault) is the shared line.
    saveError.value = e instanceof ApiError && e.status < 500 ? `Your changes were not saved. ${errorMessage(e)}` : NOT_SAVED
    if (e instanceof ApiError) setErrors(e.violations)
  }
})

/**
 * Save keeps its focus while it waits (aria-disabled, never disabled): a press then does nothing. It is busy from the
 * press on, validation included, so a second press never sends twice and no switch moves under a save.
 */
async function save(): Promise<void> {
  if (!canSave.value) return
  saving.value = true
  try {
    await submit()
  } finally {
    saving.value = false
  }
}

/**
 * Web Push in this browser acts at once, apart from Save: turning it on asks the browser for permission (only on this
 * click), subscribes and registers the browser; turning it off unregisters it. The desktop app shows its notifications
 * natively instead and has no such card.
 */
const browser = webPushSupported()
const browserOn = ref(false)
const browserBusy = ref(false)
const browserBlocked = ref(false)
const browserError = ref<string | null>(null)

async function switchBrowser(): Promise<void> {
  if (browserBusy.value) return
  const on = !browserOn.value
  browserBusy.value = true
  browserBlocked.value = false
  browserError.value = null
  try {
    if (on) {
      const userId = auth.me?.id
      if (userId === undefined) {
        throw new Error('Your account is still loading. Try again in a moment.')
      }
      await enableWebPush((path) => auth.api(path), (method, path, body) => auth.send(method, path, body), userId)
    } else {
      await disableWebPush((method, path, body) => auth.send(method, path, body))
    }
    browserOn.value = (await currentSubscription()) !== null
  } catch (e) {
    if (on && Notification.permission === 'denied') {
      browserBlocked.value = true
    } else {
      browserError.value = errorMessage(e)
    }
  } finally {
    browserBusy.value = false
  }
}

/** The user's settings. Until they are read no switch is drawn, so a switch never shows a value that is not theirs. */
async function loadSettings(): Promise<void> {
  try {
    applySaved(await auth.api<NotificationSettings>('/api/v1/notification-settings'))
    loadFailed.value = false
  } catch {
    loadFailed.value = true
  }
}

const channelList = ref<HTMLElement | null>(null)

/**
 * Reads the settings again from the attention row, which stays while it reads (so its button keeps the focus) and
 * again if the read fails. Once they are read the row goes, and the focus moves to the first switch, not to the page.
 */
async function retry(): Promise<void> {
  await loadSettings()
  if (loadFailed.value) return
  await nextTick()
  channelList.value?.querySelector<HTMLElement>('[role="switch"]')?.focus()
}

onMounted(async () => {
  const reads: Promise<void>[] = [loadSettings()]
  if (browser) {
    reads.push(
      (async () => {
        try {
          browserOn.value = Notification.permission === 'granted' && (await currentSubscription()) !== null
        } catch (e) {
          browserError.value = errorMessage(e)
        }
      })(),
    )
  }
  await Promise.all(reads)
  loading.value = false
})
</script>

<template>
  <section class="notifications">
    <header class="header">
      <div class="heading">
        <h2>Notifications</h2>
        <p>Only for new mail that needs you: Do or Hand over. The rest waits until you look.</p>
      </div>
      <span class="result" role="status">{{ message }}</span>
      <button type="button" class="button button-primary save" :aria-disabled="canSave ? undefined : 'true'" :aria-busy="saving ? 'true' : undefined" @click="save">
        Save
      </button>
    </header>

    <p v-if="loading" class="state" role="status"><LogoLoader /> Loading your settings…</p>
    <template v-else>
      <AttentionRow v-if="loadFailed" tone="danger" text="Your notification settings could not be loaded." action="Try again" @act="retry" />
      <AttentionRow v-if="saveError" tone="danger" :text="saveError" />

      <template v-if="saved">
        <section class="group" aria-labelledby="notify-channels">
          <h3 id="notify-channels" class="label">Notify me of new mail on</h3>
          <div ref="channelList" role="list" class="card">
            <ListRow v-for="channel in CHANNELS" :key="channel.value" class="row">
              <template #mark><span class="tile"><AppIcon :name="channel.icon" :size="18" /></span></template>
              <template #title><span :id="`notify-${channel.value}`">{{ channel.label() }}</span></template>
              <template #line><span :id="`notify-${channel.value}-line`">{{ channel.hint }}</span></template>
              <template #action>
                <ToggleSwitch
                  :model-value="channels.includes(channel.value)"
                  :labelledby="`notify-${channel.value}`"
                  :describedby="`notify-${channel.value}-line`"
                  :locked="saving"
                  @update:model-value="(on: boolean) => setChannel(channel.value, on)"
                />
              </template>
            </ListRow>
          </div>
        </section>

        <div role="list" aria-label="How notifications behave" class="card">
          <ListRow class="row">
            <template #title><span id="notify-hold">Hold notifications while I am in a meeting</span></template>
            <template #line><span id="notify-hold-line">Focus blocks hold them too, and quiet hours make them silent.</span></template>
            <template #action>
              <ToggleSwitch v-model="holdInMeetings" labelledby="notify-hold" describedby="notify-hold-line" :locked="saving" @update:model-value="edited" />
            </template>
          </ListRow>
          <ListRow class="row">
            <template #title><span id="notify-previews">Show message content</span></template>
            <template #line>
              <span id="notify-previews-line">Sender, subject and first words; on a phone these pass through Expo, Apple and Google unencrypted.</span>
            </template>
            <template #action>
              <ToggleSwitch v-model="previews" labelledby="notify-previews" describedby="notify-previews-line" :locked="saving" @update:model-value="edited" />
            </template>
          </ListRow>
        </div>
      </template>

      <div v-if="browser" role="list" aria-label="This browser" class="card">
        <ListRow class="row">
          <template #title>This browser</template>
          <template #line>
            <span aria-live="polite">{{
              browserOn ? 'On. Notifications come here, also while Tresso is closed.' : 'Off. Turn it on only if you do not use the Tresso app on this computer.'
            }}</span>
          </template>
          <template #action>
            <button type="button" class="button row-button" :aria-disabled="browserBusy ? 'true' : undefined" :aria-busy="browserBusy ? 'true' : undefined" @click="switchBrowser">
              {{ browserOn ? 'Turn off' : 'Turn on' }}
            </button>
          </template>
          <AttentionRow v-if="browserBlocked" tone="danger" :text="BLOCKED" />
          <AttentionRow v-else-if="browserError" tone="danger" :text="browserError" />
        </ListRow>
      </div>
    </template>
  </section>
</template>

<style scoped>
.notifications {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.heading {
  display: flex;
  flex: 1 1 260px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 24px;
  line-height: 30px;
  font-weight: 700;
}
.heading p {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-2);
}
/* The quiet result of the last save, left of Save. It is always there, so a screen reader hears it fill in. */
.result {
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-2);
}
.save {
  flex-shrink: 0;
}
/* Nothing to save yet, or a save in flight: dimmed, but it keeps its focus. */
.save[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.save[aria-disabled='true']:hover {
  background: var(--ink);
}
.save[aria-disabled='true']:active {
  transform: none;
}
.state {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  padding: 24px 4px;
  font-size: 14px;
  line-height: 20px;
  color: var(--ink-2);
}
.group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
/* The section label: 12/16, 600, in the second ink. */
.label {
  margin: 0;
  padding: 8px 4px 0;
  font-size: 12px;
  line-height: 16px;
  font-weight: 600;
  color: var(--ink-2);
}
/* The card that holds rows of one kind: paper, a hairline edge drawn inside, radius 14. */
.card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-panel);
  background: var(--paper);
  box-shadow: inset 0 0 0 1px var(--line);
}
/* A setting's title and its one sentence wrap rather than lose words (the privacy note above all). */
.row :deep(.title),
.row :deep(.line) {
  white-space: normal;
}
.tile {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-card);
  background: var(--tile);
  color: var(--ink-2);
}
/* The one control of the browser row: it acts at once, so it is a button, not a switch. */
.row-button {
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  background: var(--paper);
  color: var(--ink);
}
.row-button:hover {
  background: var(--ground);
}
.row-button[aria-disabled='true'] {
  opacity: 0.55;
  cursor: default;
}
</style>
