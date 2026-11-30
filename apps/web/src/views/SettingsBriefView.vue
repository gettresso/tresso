<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import type { DailyBriefSettings, NotificationChannel } from '@tresso/core'
import { ApiError, serverSaid } from '@/api/errors'
import { briefSettingsSchema, type BriefSettingsValues } from '@/forms/brief'
import { useBriefStore } from '@/stores/brief'
import AppIcon from '@/components/AppIcon.vue'
import AttentionRow from '@/components/AttentionRow.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import ListRow from '@/components/ListRow.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'

const store = useBriefStore()
const loading = ref(true)
/** The settings could not be read: the rows stay away, so nothing can overwrite what is stored with defaults. */
const loadFailed = ref(false)
/** Try again is reading the settings; AttentionRow ignores a press meanwhile. */
const retrying = ref(false)
/** Try again failed as well: the row says so in other words, so the outcome is announced. */
const retryFailed = ref(false)
const saving = ref(false)
/** Why a save failed when no field shows it (the connection, the server); null when nothing failed. */
const saveFailure = ref<string | null>(null)
/** The result beside Save after a save; gone once the form changes again. */
const savedNotice = ref(false)

/** The email digest's line names the address it goes to; the template writes it out with that address. */
const CHANNELS: { value: NotificationChannel; label: string; icon: 'phone' | 'monitor' | 'mail'; line: string | null }[] = [
  { value: 'phone', label: 'Phone', icon: 'phone', line: 'A push to the Tresso app on your phone.' },
  { value: 'desktop', label: 'Desktop and browser', icon: 'monitor', line: 'A notification on the computers where you allowed them.' },
  { value: 'email', label: 'Email digest', icon: 'mail', line: null },
]

const { defineField, handleSubmit, errors, meta, resetForm, setErrors } = useForm<BriefSettingsValues>({
  validationSchema: toTypedSchema(briefSettingsSchema),
  initialValues: { enabled: true, deliverAt: '08:00', channels: [] },
})
const [enabled] = defineField('enabled')
const [deliverAt] = defineField('deliverAt')
const [channels] = defineField('channels')

const zone = computed(() => store.settings?.timeZone.split('_').join(' ') ?? '')

/** The next brief as stored, in the user's locale; null while the brief is off. */
const nextBrief = computed(() => {
  const at = store.settings?.nextBriefAt
  if (at === null || at === undefined) {
    return null
  }
  const date = new Date(at)
  return `${date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}, ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
})
/** After a save: the result and, with the brief on, when the next one comes, so a new time is confirmed at once. */
const savedText = computed(() => {
  if (!savedNotice.value) return ''
  return nextBrief.value === null ? 'Saved.' : `Saved. Next brief ${nextBrief.value}.`
})
/** The next brief beside Save while the brief is on and nothing waits to be saved. */
const nextLabel = computed(() => (nextBrief.value !== null && enabled.value && !meta.value.dirty && !saving.value && !savedNotice.value ? nextBrief.value : null))
/** What is wrong with the time; the time cannot be reached while the brief is off, so nothing shows then. */
const timeError = computed(() => (enabled.value ? errors.value.deliverAt : undefined))
/** Where the email digest goes; the row names it only once the settings say. */
const emailAddress = computed(() => store.settings?.emailAddress ?? '')

/** The ids that describe a channel's switch: its line, why it is locked, what the server refused. */
function channelDescribedBy(channel: NotificationChannel): string | undefined {
  const ids = [
    ...(channel !== 'email' || emailAddress.value !== '' ? [`brief-channel-${channel}-line`] : []),
    ...(enabled.value ? [] : ['brief-channels-locked']),
    ...(saving.value ? ['brief-saving'] : []),
    ...(errors.value.channels ? ['brief-channels-error'] : []),
  ]
  return ids.length > 0 ? ids.join(' ') : undefined
}

/** Save is on once something differs from what is stored, and off while a save is on its way. */
const canSave = computed(() => !loading.value && !loadFailed.value && !saving.value && meta.value.dirty)
/** Leaving asks while the form differs from what is stored; while a save is on its way it waits for that save first. */
const { asking, question, discard, keep } = useDiscardGuard({ dirty: () => meta.value.dirty, saving })

/** Channels in the order of the page, so the same choice never reads as a change. */
function ordered(list: readonly NotificationChannel[]): NotificationChannel[] {
  return CHANNELS.map((channel) => channel.value).filter((value) => list.includes(value))
}

function formValues(settings: DailyBriefSettings): BriefSettingsValues {
  return { enabled: settings.enabled, deliverAt: settings.deliverAt, channels: ordered(settings.channels) }
}

function setChannel(channel: NotificationChannel, on: boolean): void {
  const rest = channels.value.filter((value) => value !== channel)
  channels.value = ordered(on ? [...rest, channel] : rest)
}

watch(
  () => meta.value.dirty,
  (dirty) => {
    if (dirty) {
      savedNotice.value = false
    }
  },
)

async function load(): Promise<boolean> {
  try {
    resetForm({ values: formValues(await store.load()) })
    loadFailed.value = false
    return true
  } catch {
    loadFailed.value = true
    return false
  } finally {
    loading.value = false
  }
}

onMounted(load)

/**
 * Reads the settings again; the row is busy meanwhile. Once they are there, focus goes to the first switch,
 * as Try again is gone; when it fails again, the row says so in other words, which is announced.
 */
async function retry(): Promise<void> {
  retrying.value = true
  try {
    if (await load()) {
      retryFailed.value = false
      await nextTick()
      document.getElementById('brief-enabled')?.focus()
    } else {
      retryFailed.value = true
    }
  } finally {
    retrying.value = false
  }
}

/**
 * What the server refused on a field the page can show it on. The API reports a refused channel as channels[0]; the
 * page shows it under the whole group. A refused switch for the brief itself has no field to show it: it goes to the
 * red row.
 */
function fieldErrors(violations: Record<string, string>): Partial<Record<'deliverAt' | 'channels', string>> {
  const mapped: Partial<Record<'deliverAt' | 'channels', string>> = {}
  for (const [path, message] of Object.entries(violations)) {
    if (path.startsWith('channels')) mapped.channels = message
    else if (path === 'deliverAt') mapped.deliverAt = message
  }
  return mapped
}

/** Moves focus to the first field that says what is wrong; false when no field does. */
async function focusFirstInvalid(): Promise<boolean> {
  await nextTick()
  const id = timeError.value ? 'brief-time' : errors.value.channels ? 'brief-channel-phone' : null
  if (id === null) {
    return false
  }
  document.getElementById(id)?.focus()
  return true
}

async function send(values: BriefSettingsValues): Promise<void> {
  saving.value = true
  saveFailure.value = null
  savedNotice.value = false
  try {
    resetForm({ values: formValues(await store.save({ enabled: values.enabled, deliverAt: values.deliverAt, channels: values.channels })) })
    savedNotice.value = true
  } catch (e) {
    // What the server refused shows on its field; anything else is the one red row, with the server's words if any.
    if (e instanceof ApiError) {
      setErrors(fieldErrors(e.violations))
    }
    if (!(await focusFirstInvalid())) {
      const words = serverSaid(e)
      saveFailure.value = words === null ? 'Your changes were not saved. Check your connection and save again.' : `Your changes were not saved. ${words}`
    }
  } finally {
    saving.value = false
  }
}

const submit = handleSubmit(send, () => void focusFirstInvalid())

/**
 * A press while Save waits for a change (or for a save on its way) does nothing. With the brief off the time cannot be
 * changed or reached, so it is not checked: the stored time goes along unchanged.
 */
function save(): void {
  if (!canSave.value) {
    return
  }
  if (enabled.value) {
    void submit()
    return
  }
  void send({ enabled: false, deliverAt: store.settings?.deliverAt ?? deliverAt.value, channels: channels.value })
}
</script>

<template>
  <form class="brief-settings" aria-labelledby="brief-settings-title" novalidate @submit.prevent="save">
    <header class="header">
      <div class="heading">
        <h2 id="brief-settings-title">Daily brief</h2>
        <p>Once a day, mail that is good to know comes together in one brief. It always shows in the app.</p>
      </div>
      <!-- The save result is announced once; the next brief in its place is plain text, so its updates stay quiet. -->
      <span class="result">
        <span role="status">{{ savedText }}</span>
        <template v-if="nextLabel">Next brief {{ nextLabel }}</template>
      </span>
      <button type="submit" class="button button-primary save" :aria-disabled="canSave ? undefined : 'true'" :aria-busy="saving ? 'true' : undefined">Save</button>
    </header>

    <DiscardQuestion v-if="asking" v-bind="question" @discard="discard" @keep="keep" />

    <!--
      Busy while Try again reads, the row too, so its first words meanwhile are not read out as a failure; every failure
      after it ends turns them into "still", so each one is announced.
    -->
    <AttentionRow
      v-if="loadFailed"
      tone="danger"
      :text="retryFailed && !retrying ? 'Your daily brief settings still could not be loaded.' : 'Your daily brief settings could not be loaded.'"
      action="Try again"
      :busy="retrying"
      :aria-busy="retrying ? 'true' : undefined"
      @act="retry"
    />
    <p v-else-if="loading" class="state" role="status"><LogoLoader /> Loading…</p>

    <template v-else>
      <AttentionRow v-if="saveFailure !== null" tone="danger" :text="saveFailure" />

      <!-- Why the fields do not change while a save runs: read with each locked one. -->
      <span id="brief-saving" hidden>Your changes are being saved.</span>
      <div role="list" aria-label="The brief" class="card">
        <ListRow wrap>
          <template #title><span id="brief-enabled-title">Make a daily brief</span></template>
          <template #line><span id="brief-enabled-line">Without it, mail to know stays in its smart inbox until you get to it.</span></template>
          <template #action>
            <ToggleSwitch
              id="brief-enabled"
              v-model="enabled"
              labelledby="brief-enabled-title"
              :describedby="saving ? 'brief-enabled-line brief-saving' : 'brief-enabled-line'"
              :locked="saving"
            />
          </template>
        </ListRow>
        <ListRow wrap :class="{ dim: !enabled }">
          <template #title><label for="brief-time">Time</label></template>
          <template #line>
            <span v-if="timeError" id="brief-time-note" class="field-error">{{ timeError }}</span>
            <span v-else id="brief-time-note">In your time zone, {{ zone }}.</span>
          </template>
          <template #action>
            <input
              id="brief-time"
              v-model="deliverAt"
              class="time"
              type="time"
              step="60"
              required
              :disabled="!enabled"
              :readonly="saving"
              :aria-invalid="timeError ? 'true' : undefined"
              :aria-describedby="saving ? 'brief-time-note brief-saving' : 'brief-time-note'"
            />
          </template>
        </ListRow>
      </div>

      <!--
        Not dimmed as a whole while the brief is off: the locked switches dim themselves, and the rows keep their text at
        full strength so what each channel is stays readable.
      -->
      <section class="section" aria-labelledby="brief-channels-title">
        <h3 id="brief-channels-title" class="label">Also send it to</h3>
        <div role="list" aria-labelledby="brief-channels-title" class="card">
          <ListRow v-for="channel in CHANNELS" :key="channel.value" wrap>
            <template #mark>
              <span class="tile"><AppIcon :name="channel.icon" :size="18" /></span>
            </template>
            <template #title><span :id="`brief-channel-${channel.value}-title`">{{ channel.label }}</span></template>
            <template v-if="channel.line !== null || emailAddress !== ''" #line>
              <span v-if="channel.line !== null" :id="`brief-channel-${channel.value}-line`">{{ channel.line }}</span>
              <span v-else :id="`brief-channel-${channel.value}-line`">Sent to <bdi>{{ emailAddress }}</bdi>, the address your notifications go to.</span>
            </template>
            <template #action>
              <ToggleSwitch
                :id="`brief-channel-${channel.value}`"
                :model-value="channels.includes(channel.value)"
                :labelledby="`brief-channel-${channel.value}-title`"
                :describedby="channelDescribedBy(channel.value)"
                :locked="!enabled || saving"
                @update:model-value="setChannel(channel.value, $event)"
              />
            </template>
          </ListRow>
        </div>
        <p v-if="!enabled" id="brief-channels-locked" class="visually-hidden">Off while the daily brief is off.</p>
        <p v-if="errors.channels" id="brief-channels-error" class="field-error">{{ errors.channels }}</p>
      </section>
    </template>
  </form>
</template>

<style scoped>
.brief-settings {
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
/* Quiet text left of Save: the result of a save, or when the next brief comes. */
.result {
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-2);
}
.save {
  flex-shrink: 0;
}
/* Dimmed until something changed; it stays focusable, so focus is not lost when a save turns it off. */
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
/* The card that holds rows of one kind (the List row board): paper, a hairline edge drawn inside, radius 14. */
.card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-panel);
  background: var(--paper);
  box-shadow: inset 0 0 0 1px var(--line);
}
.section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.label {
  margin: 0;
  padding: 8px 4px 0;
  font-size: 12px;
  line-height: 16px;
  font-weight: 600;
  color: var(--ink-2);
}
/* While the brief is off, its time is drawn dimmed and does nothing. (The channels' locked switches dim themselves.) */
.dim {
  opacity: 0.5;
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
.time {
  height: 36px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  background: var(--paper);
  color: var(--ink);
  font: 400 14px var(--font-ui);
}
.time[aria-invalid='true'] {
  border-color: var(--danger);
}
/*
 * Read only while a save runs: dimmed as the page's other controls that wait (Save). Not while the brief is off: then
 * its row is dimmed already, and both would multiply.
 */
.time[readonly]:not(:disabled) {
  opacity: 0.4;
  cursor: default;
}
.field-error {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--danger);
}
</style>
