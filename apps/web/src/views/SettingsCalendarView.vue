<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import type { SchedulingPreferences, SchedulingPreferencesUpdate } from '@tresso/core'
import { ApiError, serverSaid } from '@/api/errors'
import { calendarSettingsSchema, type CalendarSettingsValues } from '@/forms/calendarSettings'
import { useAuthStore } from '@/stores/auth'
import { useMeetingAppsStore } from '@/stores/meetingApps'
import AttentionRow from '@/components/AttentionRow.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import ListRow from '@/components/ListRow.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'

const PATH = '/api/v1/calendar/scheduling-preferences'

const auth = useAuthStore()
const meetingApps = useMeetingAppsStore()
/** Zoom is named only when this server offers it; until the preferences are read, it is not. */
const meetingText = computed(() =>
  meetingApps.preferences?.apps.includes('zoom') ? 'Google Meet, Microsoft Teams, Zoom and your own link.' : 'Google Meet, Microsoft Teams and your own link.',
)
const loading = ref(true)
/** The preferences could not be read: the rows stay away, so nothing can overwrite what is stored with a default. */
const loadFailed = ref(false)
/** Try again is reading the preferences; AttentionRow ignores a press meanwhile. */
const retrying = ref(false)
/** Try again failed as well: the row says so in other words, so the outcome is announced. */
const retryFailed = ref(false)
const saving = ref(false)
/** Why a save failed when no field shows it (the connection, the server); null when nothing failed. */
const saveFailure = ref<string | null>(null)
/** What was saved, for the line beside Save; null before a save and once the form changes again. */
const savedPlan = ref<boolean | null>(null)

const { defineField, handleSubmit, errors, meta, resetForm, setErrors } = useForm<CalendarSettingsValues>({
  validationSchema: toTypedSchema(calendarSettingsSchema),
  initialValues: { planTodos: false },
})
const [planTodos] = defineField('planTodos')

/** Save is on once the switch differs from what is stored, and off while a save is on its way. */
const canSave = computed(() => !loading.value && !loadFailed.value && !saving.value && meta.value.dirty)
/** Leaving asks while the form differs from what is stored; while a save is on its way it waits for that save first. */
const { asking, question, discard, keep } = useDiscardGuard({ dirty: () => meta.value.dirty, saving })

/** The switch's line, why it does not move while a save runs, and what the server refused. */
const planTodosDescribedBy = computed(() =>
  ['calendar-plan-todos-line', ...(saving.value ? ['calendar-saving'] : []), ...(errors.value.planTodos ? ['calendar-plan-todos-error'] : [])].join(' '),
)

const savedText = computed(() => {
  if (savedPlan.value === null) return ''
  return savedPlan.value ? 'Saved. Your open todos are being planned.' : 'Saved. Planned time stays until you remove it.'
})

watch(
  () => meta.value.dirty,
  (dirty) => {
    if (dirty) {
      savedPlan.value = null
    }
  },
)

async function load(): Promise<boolean> {
  try {
    const preferences = await auth.api<SchedulingPreferences>(PATH)
    resetForm({ values: { planTodos: preferences.planTodos } })
    loadFailed.value = false
    return true
  } catch {
    loadFailed.value = true
    return false
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  // Only for the words of the Meeting links row; the page works without them.
  meetingApps.ensureLoaded().catch(() => undefined)
  void load()
})

/**
 * Reads the preferences again; the row is busy meanwhile. Once they are there, focus goes to the switch, as
 * Try again is gone; when it fails again, the row says so in other words, which is announced.
 */
async function retry(): Promise<void> {
  retrying.value = true
  try {
    if (await load()) {
      retryFailed.value = false
      await nextTick()
      document.getElementById('calendar-plan-todos')?.focus()
    } else {
      retryFailed.value = true
    }
  } finally {
    retrying.value = false
  }
}

/** Moves focus to the switch when the server refused it; false when no field says what is wrong. */
async function focusFirstInvalid(): Promise<boolean> {
  await nextTick()
  if (errors.value.planTodos === undefined) {
    return false
  }
  document.getElementById('calendar-plan-todos')?.focus()
  return true
}

const submit = handleSubmit(async (current) => {
  saving.value = true
  saveFailure.value = null
  savedPlan.value = null
  try {
    const update: SchedulingPreferencesUpdate = { planTodos: current.planTodos }
    const saved = await auth.send<SchedulingPreferences>('PATCH', PATH, update)
    resetForm({ values: { planTodos: saved.planTodos } })
    savedPlan.value = saved.planTodos
  } catch (e) {
    // What the server refused shows under the switch; anything else is the one red row, with the server's words if any.
    if (e instanceof ApiError) {
      setErrors(e.violations)
    }
    if (!(await focusFirstInvalid())) {
      const words = serverSaid(e)
      saveFailure.value = words === null ? 'Your changes were not saved. Check your connection and save again.' : `Your changes were not saved. ${words}`
    }
  } finally {
    saving.value = false
  }
})

/** A press while Save waits for a change (or for a save on its way) does nothing. */
function save(): void {
  if (canSave.value) {
    void submit()
  }
}
</script>

<template>
  <form class="calendar-settings" aria-labelledby="calendar-settings-title" novalidate @submit.prevent="save">
    <header class="header">
      <div class="heading">
        <h2 id="calendar-settings-title">Calendar</h2>
        <p>How Tresso uses your calendar for the things you have to do.</p>
      </div>
      <span class="result" role="status">{{ savedText }}</span>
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
      :text="retryFailed && !retrying ? 'Your calendar settings still could not be loaded.' : 'Your calendar settings could not be loaded.'"
      action="Try again"
      :busy="retrying"
      :aria-busy="retrying ? 'true' : undefined"
      @act="retry"
    />
    <p v-else-if="loading" class="state" role="status"><LogoLoader /> Loading…</p>

    <template v-else>
      <AttentionRow v-if="saveFailure !== null" tone="danger" :text="saveFailure" />

      <!-- Why the fields do not change while a save runs: read with each locked one. -->
      <span id="calendar-saving" hidden>Your changes are being saved.</span>
      <div role="list" aria-label="Calendar" class="card">
        <ListRow wrap>
          <template #title><span id="calendar-plan-todos-title">Plan todos in my calendar</span></template>
          <template #line>
            <span id="calendar-plan-todos-line">
              A todo with a due date and a duration gets free time in your working hours before it is due. Only you see that
              time, and Tresso suggests no meetings over it.
            </span>
          </template>
          <template #action>
            <ToggleSwitch
              id="calendar-plan-todos"
              v-model="planTodos"
              labelledby="calendar-plan-todos-title"
              :describedby="planTodosDescribedBy"
              :aria-invalid="errors.planTodos ? 'true' : undefined"
              :locked="saving"
            />
          </template>
          <p v-if="errors.planTodos" id="calendar-plan-todos-error" class="field-error">{{ errors.planTodos }}</p>
        </ListRow>
        <ListRow wrap>
          <template #title>Meeting links</template>
          <template #line>{{ meetingText }}</template>
          <template #action>
            <RouterLink :to="{ name: 'settings-meeting-apps' }" class="button row-button">Meeting apps</RouterLink>
          </template>
        </ListRow>
      </div>
    </template>
  </form>
</template>

<style scoped>
.calendar-settings {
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
/* Quiet text left of Save: the result of a save. */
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
/* The one control of a row: a plain button with a hairline edge, below the head's 36. */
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
.field-error {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--danger);
}
</style>
