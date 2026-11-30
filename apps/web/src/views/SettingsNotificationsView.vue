<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import type { NotificationChannel, NotificationSettings } from '@tresso/core'
import { ApiError, serverSaid } from '@/api/errors'
import { mailNotificationPatch, mailNotificationSchema, mailNotificationValues, type MailNotificationValues } from '@/forms/notifications'
import { isDesktop } from '@/platform/desktop'
import { currentSubscription, disableWebPush, enableWebPush, webPushSupported } from '@/platform/webPush'
import { useAuthStore } from '@/stores/auth'
import AppIcon from '@/components/AppIcon.vue'
import AttentionRow from '@/components/AttentionRow.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import ListRow from '@/components/ListRow.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'

type Channel = { value: NotificationChannel; icon: 'phone' | 'monitor' | 'mail'; label: () => string; hint: string }

/** The desktop app names its own channel after the computer it runs on; the label is read when the page draws. */
const CHANNELS: Channel[] = [
  { value: 'phone', icon: 'phone', label: () => 'Phone', hint: 'The Tresso app on your phone.' },
  { value: 'desktop', icon: 'monitor', label: () => (isDesktop ? 'This computer and browsers' : 'Desktop app and browsers'), hint: 'Browsers where notifications are on.' },
  { value: 'email', icon: 'mail', label: () => 'Email', hint: 'A message to your notification address.' },
]

const NOT_SAVED = 'Your changes were not saved. Check your connection and save again.'
const BLOCKED = 'Your browser blocks notifications for Tresso. Allow them in the browser settings.'
const BROWSER_FAILED = 'This browser could not be set up. Check your connection and try again.'

/**
 * What to say when turning this browser on or off failed. The page's own sentences (webPush.ts and this file throw a
 * plain Error with words written for the user) stay as they are. A failed request, or a browser part that gave up
 * (a TypeError from fetch, a DOMException from the push service), says the server's reason when it gave one, else
 * the plain sentence.
 */
function browserProblem(error: unknown): string {
  if (error instanceof Error && error.constructor === Error) return error.message
  return serverSaid(error) ?? BROWSER_FAILED
}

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
/**
 * Leaving asks while the switches differ from what is saved; while a save is on its way it waits for that save first.
 * The browser's row acts at once, so it never holds a change.
 */
const { asking, question, discard, keep } = useDiscardGuard({ dirty: changed, saving })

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

/** A switch's description: its row's line, and while a save runs (the switch is locked) why it does not move. */
function lockReason(line: string): string {
  return saving.value ? `${line} notify-saving` : line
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
    // The server's own reason when it gave one; anything else (no connection, an answer without a reason) is the shared line.
    const said = serverSaid(e)
    saveError.value = said === null ? NOT_SAVED : `Your changes were not saved. ${said}`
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
      browserError.value = browserProblem(e)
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
const retrying = ref(false)
/** How often Try again failed: the row's sentence changes then, so its status says the outcome again. */
const failedRetries = ref(0)

/**
 * Reads the settings again from the attention row, which stays while it reads (busy: AttentionRow ignores a second
 * press, and its button keeps the focus). A read that fails again says so in the row; once the settings are read the row goes, and the focus
 * moves to the first switch, not to the page.
 */
async function retry(): Promise<void> {
  retrying.value = true
  try {
    await loadSettings()
  } finally {
    retrying.value = false
  }
  if (loadFailed.value) {
    failedRetries.value += 1
    return
  }
  await nextTick()
  channelList.value?.querySelector<HTMLElement>('[role="switch"]')?.focus()
}

/**
 * The row's sentence. While Try again reads it is the first one again, but the row is aria-busy then, so that change is
 * not read out as a failure; a read that fails again turns it into "still" as the row stops being busy, so the row's
 * polite status changes and says the outcome after every press.
 */
const loadFailedText = computed(() =>
  failedRetries.value === 0 || retrying.value
    ? 'Your notification settings could not be loaded.'
    : 'Your notification settings could still not be loaded. Check your connection and try again.',
)

onMounted(async () => {
  const reads: Promise<void>[] = [loadSettings()]
  if (browser) {
    reads.push(
      (async () => {
        try {
          browserOn.value = Notification.permission === 'granted' && (await currentSubscription()) !== null
        } catch (e) {
          browserError.value = browserProblem(e)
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

    <DiscardQuestion v-if="asking" v-bind="question" @discard="discard" @keep="keep" />

    <p v-if="loading" class="state" role="status"><LogoLoader /> Loading your settings…</p>
    <template v-else>
      <AttentionRow v-if="loadFailed" tone="danger" :text="loadFailedText" action="Try again" :busy="retrying" :aria-busy="retrying ? 'true' : undefined" @act="retry" />
      <AttentionRow v-if="saveError" tone="danger" :text="saveError" />

      <template v-if="saved">
        <!-- Why the switches do not move while a save runs: read with each locked switch. -->
        <span id="notify-saving" hidden>Your changes are being saved.</span>
        <section class="group" aria-labelledby="notify-channels">
          <h3 id="notify-channels" class="label">Notify me of new mail on</h3>
          <div ref="channelList" role="list" class="card">
            <ListRow v-for="channel in CHANNELS" :key="channel.value" wrap>
              <template #mark><span class="tile"><AppIcon :name="channel.icon" :size="18" /></span></template>
              <template #title><span :id="`notify-${channel.value}`">{{ channel.label() }}</span></template>
              <template #line><span :id="`notify-${channel.value}-line`">{{ channel.hint }}</span></template>
              <template #action>
                <ToggleSwitch
                  :model-value="channels.includes(channel.value)"
                  :labelledby="`notify-${channel.value}`"
                  :describedby="lockReason(`notify-${channel.value}-line`)"
                  :locked="saving"
                  @update:model-value="(on: boolean) => setChannel(channel.value, on)"
                />
              </template>
            </ListRow>
          </div>
        </section>

        <div role="list" aria-label="How notifications behave" class="card">
          <ListRow wrap>
            <template #title><span id="notify-hold">Hold notifications while I am in a meeting</span></template>
            <template #line><span id="notify-hold-line">Focus blocks hold them too, and quiet hours make them silent.</span></template>
            <template #action>
              <ToggleSwitch v-model="holdInMeetings" labelledby="notify-hold" :describedby="lockReason('notify-hold-line')" :locked="saving" @update:model-value="edited" />
            </template>
          </ListRow>
          <ListRow wrap>
            <template #title><span id="notify-previews">Show message content</span></template>
            <template #line>
              <span id="notify-previews-line">Sender, subject and first words; on a phone these pass through Expo, Apple and Google unencrypted. Off, a
                notification only says which account has new mail.</span
              >
            </template>
            <template #action>
              <ToggleSwitch v-model="previews" labelledby="notify-previews" :describedby="lockReason('notify-previews-line')" :locked="saving" @update:model-value="edited" />
            </template>
          </ListRow>
        </div>
      </template>

      <div v-if="browser" role="list" aria-label="This browser" class="card">
        <ListRow wrap>
          <template #title>This browser</template>
          <template #line>
            <span aria-live="polite">{{
              browserOn ? 'On. Notifications come here, also while Tresso is closed. If you also use the Tresso app here, you get each one twice.' : 'Off. Turn it on only if you do not use the Tresso app on this computer.'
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
