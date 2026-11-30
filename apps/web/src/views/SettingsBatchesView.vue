<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useFieldArray, useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import { MAX_BATCH_TIMES, oneClickUnsubscribeAvailable, type BatchSchedule } from '@tresso/core'
import { ApiError } from '@/api/errors'
import { batchScheduleSchema, browserTimeZone, timeZones, type BatchScheduleValues } from '@/forms/batches'
import { useBatchesStore } from '@/stores/batches'
import { useMailStore } from '@/stores/mail'
import AppIcon from '@/components/AppIcon.vue'
import AttentionRow from '@/components/AttentionRow.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import ListRow from '@/components/ListRow.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import ProviderMark from '@/components/ProviderMark.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'

const batches = useBatchesStore()
const mail = useMailStore()
/** Mail server accounts: their batches offer no Unsubscribe button, so each gets a row that says why. */
const withoutUnsubscribe = computed(() => mail.accounts.filter((account) => !oneClickUnsubscribeAvailable(account)))
const saving = ref(false)
/** A save that failed for a reason no field shows (the connection, the server). */
const saveFailed = ref(false)
/** The next batch after a save, to confirm it; gone once the form changes again. */
const savedNext = ref<string | null>(null)
/** Try again is reading the times; AttentionRow ignores a press meanwhile. */
const retrying = ref(false)
/** Try again failed as well: the row says so in other words, so the outcome is announced. */
const retryFailed = ref(false)

const { defineField, handleSubmit, errors, values, meta, resetForm, setErrors, validate } = useForm<BatchScheduleValues>({
  validationSchema: toTypedSchema(batchScheduleSchema),
  initialValues: { times: [], timeZone: browserTimeZone() },
})
const { fields: times, push, remove } = useFieldArray<string>('times')
const [timeZone] = defineField('timeZone')

const fieldErrors = computed(() => errors.value as Record<string, string | undefined>)
/** What is wrong with the list as a whole: no time left (or more than allowed). */
const listError = computed(() => fieldErrors.value.times)
/** The browser's zone is offered while the user has not picked one; saving makes it theirs. */
const suggestingZone = computed(() => batches.schedule !== null && !batches.schedule.configured)
/** Save is on once something changed, and on the first visit, where saving makes the proposed zone the user's. */
const canSave = computed(() => !saving.value && (meta.value.dirty || suggestingZone.value))
/**
 * Leaving asks while the form differs from what is saved; while a save is on its way it waits for that save first. The
 * device's zone on a first visit is a proposal, not a change of the user's: it alone does not ask.
 */
const { asking, question, discard, keep: keepEditing } = useDiscardGuard({ dirty: () => meta.value.dirty, saving })
/**
 * While a save runs nothing in the form changes (the save fills it with what the server stored, so an edit meanwhile
 * would be lost): the times are read only, and Add, Remove and the zone ignore input. This element says why.
 */
const SAVING_ID = 'batches-saving'

/** A control's description while a save runs: its own ids, and why it does not act. */
function describedWhileSaving(...ids: (string | null | undefined)[]): string | undefined {
  const all = [...ids.filter((id): id is string => typeof id === 'string' && id !== ''), ...(saving.value ? [SAVING_ID] : [])]
  return all.length > 0 ? all.join(' ') : undefined
}
/** The next batch as saved; hidden while the form holds changes that would move it. */
const nextLabel = computed(() => (savedNext.value === null && !saving.value && !meta.value.dirty && !suggestingZone.value ? batches.nextBatchLabel : null))
const full = computed(() => times.value.length >= MAX_BATCH_TIMES)
// Every zone this browser knows, and the chosen one when it does not list it (some leave out "UTC").
const known = timeZones()
const zones = computed(() => {
  const chosen = values.timeZone

  return chosen && !known.includes(chosen) ? [chosen, ...known] : known
})

function fromSchedule(schedule: BatchSchedule): BatchScheduleValues {
  return { times: [...schedule.times], timeZone: schedule.configured ? schedule.timeZone : browserTimeZone() }
}

// Fills the form once the schedule is known, and follows it while the form has no changes of its own.
watch(
  () => batches.schedule,
  (schedule) => {
    if (schedule !== null && !saving.value && !meta.value.dirty) {
      resetForm({ values: fromSchedule(schedule) })
    }
  },
  { immediate: true },
)
watch(
  () => meta.value.dirty,
  (dirty) => {
    if (dirty) {
      savedNext.value = null
    }
  },
)
onMounted(() => void batches.reload())

const timeInputs = new Map<number, HTMLInputElement>()
const removeButtons = new Map<number, HTMLButtonElement>()
const addButton = ref<HTMLButtonElement | null>(null)
const zoneSelect = ref<HTMLSelectElement | null>(null)

function keep<T extends HTMLElement>(into: Map<number, T>, key: number, element: unknown): void {
  if (element instanceof HTMLElement) {
    into.set(key, element as T)
  } else {
    into.delete(key)
  }
}

/** A whole hour that is not a batch time yet, to start a new one from. */
function freeTime(): string {
  const taken = new Set(values.times ?? [])
  for (let hour = 8; hour < 32; hour++) {
    const time = `${String(hour % 24).padStart(2, '0')}:00`
    if (!taken.has(time)) {
      return time
    }
  }

  return ''
}

/** Adds a time and puts the cursor in it. */
async function add(): Promise<void> {
  if (full.value || saving.value) {
    return
  }
  push(freeTime())
  await nextTick()
  const added = times.value[times.value.length - 1]
  if (added !== undefined) {
    timeInputs.get(added.key as number)?.focus()
  }
}

/** Removes a time; focus goes to the remove button of the row that took its place, or to Add when it was the last. */
async function removeAt(index: number): Promise<void> {
  if (saving.value) {
    return
  }
  remove(index)
  // With no time left the list says so at once, as the board draws it.
  if (times.value.length === 0) {
    await validate()
  }
  await nextTick()
  const next = times.value[index]
  ;(next !== undefined ? removeButtons.get(next.key as number) : addButton.value)?.focus()
}

/** Moves focus to the first field that says what is wrong; false when no field does. */
async function focusFirstInvalid(): Promise<boolean> {
  await nextTick()
  const invalid = times.value.findIndex((_, index) => fieldErrors.value[`times[${index}]`] !== undefined)
  if (invalid !== -1) {
    timeInputs.get(times.value[invalid]!.key as number)?.focus()
    return true
  }
  if (listError.value !== undefined) {
    addButton.value?.focus()
    return true
  }
  if (fieldErrors.value.timeZone !== undefined) {
    zoneSelect.value?.focus()
    return true
  }

  return false
}

const submit = handleSubmit(
  async (current) => {
    saving.value = true
    saveFailed.value = false
    try {
      // "HH:MM" sorts as the day goes.
      const saved = await batches.save({ times: [...current.times].sort(), timeZone: current.timeZone })
      resetForm({ values: fromSchedule(saved) })
      savedNext.value = batches.nextBatchLabel
    } catch (e) {
      // What the server refused shows on its field; anything else is the one red row.
      if (e instanceof ApiError) {
        setErrors(e.violations)
      }
      saveFailed.value = !(await focusFirstInvalid())
    } finally {
      saving.value = false
    }
  },
  () => void focusFirstInvalid(),
)

/** The zone picked in the list; while a save runs the list shows the zone of the form again. */
function pickZone(event: Event): void {
  const select = event.target as HTMLSelectElement
  if (saving.value) {
    select.value = timeZone.value ?? ''
    return
  }
  timeZone.value = select.value
}

function save(): void {
  if (canSave.value) {
    void submit()
  }
}

/**
 * Loads the times again; the row is busy meanwhile. Once they are there, focus goes to the first one (or Add), as the
 * button is gone; when it fails again, the row says so in other words, which is announced.
 */
async function retry(): Promise<void> {
  retrying.value = true
  try {
    await batches.reload()
  } finally {
    retrying.value = false
  }
  if (batches.schedule === null) {
    retryFailed.value = true
    return
  }
  retryFailed.value = false
  await nextTick()
  const first = times.value[0]
  ;(first !== undefined ? timeInputs.get(first.key as number) : addButton.value)?.focus()
}
</script>

<template>
  <form class="batches" aria-labelledby="batches-title" novalidate @submit.prevent="save">
    <header class="header">
      <div class="heading">
        <h2 id="batches-title">Batched delivery</h2>
        <p>Smart inboxes that deliver in batches hold new mail until the next batch time. Turn it on per smart inbox.</p>
      </div>
      <!-- The save result is announced once; the next batch beside it is plain text, so its updates stay quiet. -->
      <span class="result">
        <span role="status">{{ savedNext !== null ? `Saved. Next batch at ${savedNext}.` : '' }}</span>
        <template v-if="nextLabel">Next batch at {{ nextLabel }}</template>
      </span>
      <button v-if="batches.schedule !== null" type="submit" class="button button-primary save" :aria-disabled="canSave ? undefined : 'true'" :aria-busy="saving ? 'true' : undefined">
        Save
      </button>
    </header>

    <DiscardQuestion v-if="asking" v-bind="question" @discard="discard" @keep="keepEditing" />

    <!--
      Busy while Try again reads, the row too, so its first words meanwhile are not read out as a failure; every failure
      after it ends turns them into "still", so each one is announced.
    -->
    <AttentionRow
      v-if="batches.schedule === null && batches.error"
      tone="danger"
      :text="retryFailed && !retrying ? 'Your batch times still could not be loaded.' : 'Your batch times could not be loaded.'"
      action="Try again"
      :busy="retrying"
      :aria-busy="retrying ? 'true' : undefined"
      @act="retry"
    />
    <p v-else-if="batches.schedule === null" class="state" role="status"><LogoLoader /> Loading…</p>

    <template v-else>
      <AttentionRow v-if="saveFailed" tone="danger" text="Your changes were not saved. Check your connection and save again." />

      <!-- Why the times, the buttons and the zone do not change while a save runs: read with each of them. -->
      <span :id="SAVING_ID" hidden>Your changes are being saved.</span>
      <section class="section" aria-labelledby="batch-times-title">
        <h3 id="batch-times-title" class="label">Batch times</h3>
        <div class="card">
          <div v-if="times.length > 0" role="list" aria-labelledby="batch-times-title">
            <div v-for="(field, index) in times" :key="field.key" role="listitem" class="time">
              <input
                :ref="(element) => keep(timeInputs, field.key as number, element)"
                v-model="field.value"
                type="time"
                class="time-input"
                :readonly="saving"
                :aria-label="`Batch time ${index + 1}`"
                :aria-invalid="fieldErrors[`times[${index}]`] ? 'true' : undefined"
                :aria-describedby="describedWhileSaving(fieldErrors[`times[${index}]`] ? `batch-time-error-${index}` : null)"
              />
              <span v-if="fieldErrors[`times[${index}]`]" :id="`batch-time-error-${index}`" class="error">{{ fieldErrors[`times[${index}]`] }}</span>
              <button
                :ref="(element) => keep(removeButtons, field.key as number, element)"
                type="button"
                class="remove"
                :aria-label="`Remove batch time ${index + 1}`"
                :aria-disabled="saving ? 'true' : undefined"
                :aria-describedby="describedWhileSaving()"
                @click="removeAt(index)"
              >
                <AppIcon name="close" :size="16" />
              </button>
            </div>
          </div>
          <div class="add-row">
            <button
              ref="addButton"
              type="button"
              class="button add"
              :aria-disabled="full || saving ? 'true' : undefined"
              :aria-describedby="describedWhileSaving(listError ? 'batch-times-error' : 'batch-times-hint')"
              @click="add"
            >
              <AppIcon name="plus" :size="16" />Add a batch time
            </button>
            <span v-if="listError" id="batch-times-error" class="error">{{ listError }}</span>
            <span v-else id="batch-times-hint" class="meta">Up to {{ MAX_BATCH_TIMES }} a day</span>
          </div>
        </div>
      </section>

      <div role="list" aria-label="Time zone" class="card">
        <ListRow>
          <template #text>
            <label for="batch-time-zone" class="row-title">Time zone</label>
            <span id="batch-time-zone-hint" class="row-line">
              {{ suggestingZone ? 'The time zone of this device. Save to use it for your batches.' : 'Batch times are in this time zone.' }}
            </span>
          </template>
          <template #action>
            <select
              id="batch-time-zone"
              ref="zoneSelect"
              :value="timeZone"
              class="zone"
              :aria-disabled="saving ? 'true' : undefined"
              :aria-invalid="errors.timeZone ? 'true' : undefined"
              :aria-describedby="describedWhileSaving('batch-time-zone-hint', errors.timeZone ? 'batch-time-zone-error' : null)"
              @change="pickZone"
            >
              <option v-for="zone in zones" :key="zone" :value="zone">{{ zone }}</option>
            </select>
          </template>
          <span v-if="errors.timeZone" id="batch-time-zone-error" class="error">{{ errors.timeZone }}</span>
        </ListRow>
      </div>

      <div v-if="withoutUnsubscribe.length > 0" role="note" class="note">
        <div role="list" aria-label="No one-click unsubscribe" class="card">
          <ListRow v-for="account in withoutUnsubscribe" :key="account.id">
            <template #mark><ProviderMark kind="mail" /></template>
            <template #text>
              <span class="row-title">No one-click unsubscribe for <span dir="auto">{{ account.emailAddress }}</span></span>
              <span class="row-line">Tresso cannot check who really sent mail on this kind of account, so unsubscribe on the sender's website.</span>
            </template>
          </ListRow>
        </div>
      </div>
    </template>
  </form>
</template>

<style scoped>
.batches {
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
.heading p,
.state {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-2);
}
.state {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 24px 4px;
  font-size: 14px;
  line-height: 20px;
}
/* Quiet text left of Save: the result of a save, or when the next batch goes out. */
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
/* The card that holds rows of one kind (the List row board): paper, a hairline edge drawn inside, radius 14. */
.card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-panel);
  background: var(--paper);
  box-shadow: inset 0 0 0 1px var(--line);
}
.time {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  min-height: 36px;
  padding: 10px 8px 10px 16px;
  border-bottom: 1px solid var(--line);
}
.time-input,
.zone {
  flex-shrink: 0;
  height: 36px;
  box-sizing: border-box;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  background: var(--paper);
  color: var(--ink);
  font: 400 14px var(--font-ui);
}
.time-input {
  width: 112px;
}
.zone {
  min-width: 200px;
  max-width: 100%;
}
.time-input[aria-invalid='true'],
.zone[aria-invalid='true'] {
  border-color: var(--danger);
}
/* Locked while a save runs: dimmed as Add and Remove, so a zone that snaps back shows why. */
.time-input[readonly],
.zone[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.time .error {
  flex: 1 1 auto;
  min-width: 0;
}
/* The quiet remove button: an icon in the second ink, named for the time it removes. */
.remove {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  margin-left: auto;
  padding: 0;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink-2);
  cursor: pointer;
}
.remove[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.remove:hover:not([aria-disabled='true']),
.add:hover:not([aria-disabled='true']) {
  background: var(--ground);
}
.add-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  min-height: 36px;
  padding: 10px 16px 10px 8px;
}
.add {
  padding: 0 10px;
  background: transparent;
  color: var(--ink);
}
.add[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.add[aria-disabled='true']:active {
  transform: none;
}
.meta {
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-2);
}
.error {
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--danger);
}
.row-title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--ink);
  overflow-wrap: anywhere;
}
.row-line {
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-2);
}
</style>
