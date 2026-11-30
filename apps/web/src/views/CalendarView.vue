<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  editScopes,
  formatDate,
  isoWeek,
  longDate,
  MONTH_NAMES,
  occurrenceWhen,
  parseWall,
  shortDate,
  toInstant,
  toWall,
  wallParts,
  type EditScope,
  type Occurrence,
  type SyncedCalendarEvent,
  type TodoBlock,
} from '@tresso/core'
import { errorMessage } from '@/api/errors'
import { JOIN_FAILED, openMeeting } from '@/calendar/join'
import { eventPanelTitle } from '@/calendar/look'
import AppIcon from '@/components/AppIcon.vue'
import CalendarAccessNotices from '@/components/CalendarAccessNotices.vue'
import FrameCapsule from '@/components/FrameCapsule.vue'
import FrameTitle from '@/components/FrameTitle.vue'
import FrameTools from '@/components/FrameTools.vue'
import AgendaList from '@/components/calendar/AgendaList.vue'
import CalendarRail from '@/components/calendar/CalendarRail.vue'
import EventDetail from '@/components/calendar/EventDetail.vue'
import EventEditor, { type EditorTarget } from '@/components/calendar/EventEditor.vue'
import MonthGrid from '@/components/calendar/MonthGrid.vue'
import ResponseButtons from '@/components/calendar/ResponseButtons.vue'
import ScopeDialog from '@/components/calendar/ScopeDialog.vue'
import TimeGrid from '@/components/calendar/TimeGrid.vue'
import TodoBlockDetail from '@/components/calendar/TodoBlockDetail.vue'
import { inView, reducedMotion } from '@/components/calendar/genie'
import { useCalendarStore, type CalendarViewKind, type KeptEditor, type Response } from '@/stores/calendar'
import { useMailStore } from '@/stores/mail'
import { useAuthStore } from '@/stores/auth'
import { useMeetingAppsStore } from '@/stores/meetingApps'
import { useComposeStore } from '@/stores/compose'
import { shortcutAllowed } from '@/mail/useMessageActions'
import { useTodosStore } from '@/stores/todos'
import KeyShortcut from '@/components/KeyShortcut.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import { useViewRequest } from '@/components/viewRequests'

const calendar = useCalendarStore()
const auth = useAuthStore()
const meetingApps = useMeetingAppsStore()
const mail = useMailStore()
const compose = useComposeStore()
const todos = useTodosStore()
const route = useRoute()
const router = useRouter()

const VIEWS: { kind: CalendarViewKind; label: string; key: string }[] = [
  { kind: 'day', label: 'Day', key: '1' },
  { kind: 'week', label: 'Week', key: '2' },
  { kind: 'month', label: 'Month', key: '3' },
  { kind: 'agenda', label: 'Agenda', key: '4' },
]

/** Why the event a link named is not open (see openLink), shown above the view until it moves or an event opens. */
const linkNotice = ref<string | null>(null)

// The route says which view and day are on screen, so the back button and links work.
watch(
  () => [route.params.view, route.params.date] as const,
  ([view, date], before) => {
    const kind = typeof view === 'string' && VIEWS.some((entry) => entry.kind === view) ? (view as CalendarViewKind) : calendar.view
    const day = typeof date === 'string' ? parseWall(date) : null
    calendar.show(kind, day ?? undefined)
    // Another view or day, not only another address (a link taken out of it): the notice is about what was there.
    if (before !== undefined && (before[0] !== view || before[1] !== date)) linkNotice.value = null
  },
  { immediate: true },
)

function go(kind: CalendarViewKind, day: number = calendar.anchor): void {
  void router.replace({ name: 'calendar', params: { view: kind, date: formatDate(day) } })
}
function step(direction: 1 | -1): void {
  calendar.step(direction)
  go(calendar.view, calendar.anchor)
}
function today(): void {
  calendar.goToday()
  go(calendar.view, calendar.anchor)
}

const title = computed(() => {
  const days = calendar.days
  if (days.length === 0) return ''
  const first = days[0]!.wall
  const last = days[days.length - 1]!.wall
  switch (calendar.view) {
    case 'day':
      return longDate(first, calendar.today)
    case 'month':
      return `${MONTH_NAMES[wallParts(calendar.anchor).month - 1]} ${wallParts(calendar.anchor).year}`
    case 'week': {
      const a = wallParts(first)
      const b = wallParts(last)
      return a.month === b.month ? `${a.day} to ${b.day} ${MONTH_NAMES[b.month - 1]}` : `${shortDate(first).slice(4)} to ${shortDate(last).slice(4)}`
    }
    case 'agenda':
      return `From ${longDate(first, calendar.today)}`
  }
  return ''
})
const subtitle = computed(() => (calendar.view === 'week' ? `Week ${isoWeek(calendar.days[0]?.wall ?? calendar.anchor)}` : ''))
const shownRange = computed(() => ({ first: calendar.days[0]?.wall ?? 0, last: calendar.days[calendar.days.length - 1]?.wall ?? 0 }))

// The minute ticks on, for the now line and what has ended.
let ticking: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  ticking = setInterval(() => (calendar.now = Date.now()), 30_000)
  window.addEventListener('keydown', onShortcut)
  // Only for the name "My own link" in the popover; without the preferences a link reads "Meeting link", and the
  // next visit tries again.
  meetingApps.ensureLoaded().catch(() => undefined)
  // Back from Settings ("Back to the event"): the event being written opens again as it was left.
  const kept = calendar.takeKeptEditor()
  if (kept !== undefined) {
    restored.value = kept
    editor.value = kept.target
  }
})
onBeforeUnmount(() => {
  if (ticking !== null) clearInterval(ticking)
  window.removeEventListener('keydown', onShortcut)
})

// Selection and detail
const selectedKey = ref<string | null>(null)
/** The occurrence a link opened (see openLink): its panel's heading takes the focus once the panel shows it. */
const focusLinked = ref<string | null>(null)
const listed = computed(() => calendar.occurrences.find((occurrence) => occurrence.key === selectedKey.value) ?? null)
/** An occurrence the server read for an old range comes without its full event; the detail fetches it. */
const completed = ref<Occurrence | null>(null)
const selected = computed(() => (completed.value !== null && completed.value.key === listed.value?.key ? completed.value : listed.value))
watch(listed, (occurrence) => {
  completed.value = null
  if (occurrence?.fromServer) {
    calendar
      .complete(occurrence)
      .then((full) => {
        if (selectedKey.value === full.key) completed.value = full
      })
      .catch((error: unknown) => (actionError.value = errorMessage(error)))
  }
})
const busy = ref(false)
const actionError = ref<string | null>(null)
const status = ref('')

function open(occurrence: Occurrence | TodoBlock): void {
  selectedKey.value = occurrence.key
  actionError.value = null
  focusLinked.value = null
  linkNotice.value = null
}

// The time planned for a todo: plan it again, give it back, or check the todo off.
const selectedTodo = computed(() => calendar.todoBlocks.find((block) => block.key === selectedKey.value) ?? null)
async function onTodo(action: 'plan' | 'unplan' | 'done'): Promise<void> {
  const block = selectedTodo.value
  if (block === null) return
  busy.value = true
  actionError.value = null
  try {
    if (action === 'plan') {
      await todos.plan(block.todo.id)
      status.value = 'Planned again.'
    } else if (action === 'unplan') {
      await todos.unplan(block.todo.id)
      status.value = 'Removed from the calendar.'
      selectedKey.value = null
    } else {
      await todos.setDone(block.todo.id, true)
      status.value = 'Todo done.'
      selectedKey.value = null
    }
  } catch (e) {
    actionError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
function closeDetail(): void {
  const key = selectedKey.value
  selectedKey.value = null
  focusLinked.value = null
  // Focus goes back to the block the detail was about.
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key ?? '')}"]`)?.focus())
}

/**
 * The occurrence a link names: where a calendar notification leads (/calendar/events/{id}?occurrence={key}, which the
 * router hands this view as `event` and `occurrence` in its query). The view moves to its day and opens it, and the
 * panel's heading takes the focus so the event is announced. The copy on this device may not have it yet (a clicked
 * notification can be quicker than the delta, a tab in the background may be behind), so as the reading pane does for
 * a conversation it pulls once, and only a read of the copy begun after a pull sent after the link came tells that the
 * event is gone; the view then stays where it is and says so. Known limit (see calendar.named): a link to a series
 * whose occurrence a row of its own moved more than two days away, or to such a row removed since, is taken for gone.
 */
const link = computed(() => {
  const { event, occurrence } = route.query
  if (typeof event !== 'string' || event === '') return null
  return { eventId: event, recurrenceId: typeof occurrence === 'string' && occurrence !== '' ? occurrence : null }
})
/** The link being looked for, as `event:occurrence`; null while there is none. */
let linked: string | null = null
/** The requests for the delta sent when that link came (see mail.pulledAsOf). */
let sentAtLink = 0
/** Whether a pull was asked for that link, because the copy did not have its event: it is asked once. */
let pulledForLink = false
/** Raised by every look for a linked occurrence, so only the newest one acts. */
let linking = 0
async function openLink(): Promise<void> {
  const wanted = link.value
  const key = wanted === null ? null : `${wanted.eventId}:${wanted.recurrenceId ?? ''}`
  if (key !== linked) {
    linked = key
    // A new link starts afresh; one that went (this view took it out of the address) leaves its notice.
    if (key !== null) {
      sentAtLink = mail.deltaRequestsSent()
      pulledForLink = false
      linkNotice.value = null
    }
  }
  if (wanted === null || !mail.ready) return
  const mine = ++linking
  // Taken before the read: a pull that ends while it runs may have stored the event after the read looked.
  const afterPull = mail.pulledAsOf > sentAtLink
  let found: Occurrence | null
  try {
    found = await calendar.named(wanted.eventId, wanted.recurrenceId)
  } catch (error) {
    // The copy could not be read (it is closing, say); the next change of the copy looks again.
    console.error('Reading the linked event from the copy on this device failed', error)
    if (mine === linking) linkNotice.value = 'This event could not be opened.'
    return
  }
  if (mine !== linking || linked !== key) return
  if (found !== null) {
    go(calendar.view, toWall(found.start, calendar.zone))
    open(found)
    focusLinked.value = found.key
  } else if (afterPull) {
    linkNotice.value = 'This event is no longer in your calendar, or its calendar is hidden.'
    void router.replace({ name: 'calendar', params: route.params })
  } else if (!pulledForLink) {
    // Not here (yet): pull now, so it either arrives or is known to be gone.
    pulledForLink = true
    void mail.syncNow()
  } else if (mail.syncState === 'error') {
    // That pull failed (offline, the server unreachable): the link stays, and a pull that works opens the event.
    linkNotice.value = 'This event opens once Tresso can sync again.'
  }
}
// Again as the copy opens, pulls, changes and fails to sync: a link may come before the copy on this device has its event.
watch([link, () => mail.ready, () => mail.pulledAsOf, () => mail.calendarRevision, () => mail.syncState], () => void openLink(), { immediate: true })

/** Moves the focus to the heading of the panel a link opened, once the panel shows that occurrence. */
function focusLinkedTitle(): void {
  if (focusLinked.value === null || selected.value?.key !== focusLinked.value) return
  // Not a panel still leaving; while one does (the panel Transition, out-in), the panel that opens comes after it, and
  // its after-enter tries again.
  const title = eventPanelTitle()
  if (title === null) return
  focusLinked.value = null
  title.focus()
}
watch([selected, focusLinked], focusLinkedTitle, { flush: 'post' })

// Editor
const editor = ref<EditorTarget | null>(null)
/** An editor the user left for Settings, opened again with its values. */
const restored = ref<KeptEditor | undefined>(undefined)
function newEvent(start?: number, allDay = false): void {
  if (calendar.newEventCalendar === null) {
    status.value = 'There is no calendar to add events to.'
    return
  }
  // Without a time: the next full hour of the day on screen.
  const nowWall = toWall(Date.now(), calendar.zone)
  const day = calendar.view === 'day' || calendar.view === 'week' ? calendar.anchor : calendar.today
  const hour = Math.min(23, wallParts(nowWall).hour + 1)
  editor.value = { kind: 'new', start: start ?? toInstant(day + hour * 3_600_000, calendar.zone), allDay }
}
// New Event in the desktop app's menu bar (see platform/menu.ts).
useViewRequest('newEvent', () => newEvent())
async function edit(): Promise<void> {
  const occurrence = selected.value
  if (occurrence === null) return
  try {
    editor.value = { kind: 'edit', occurrence: await calendar.complete(occurrence) }
  } catch (error) {
    actionError.value = errorMessage(error)
  }
}
// Moving to the next or previous period slides the days in from that side; switching views fades. The grid stays the
// same element (and keeps its scroll), it only moves for a moment.
watch(
  () => [calendar.view, calendar.anchor] as const,
  async ([view, anchor], [oldView, oldAnchor]) => {
    if (reducedMotion()) return
    await nextTick()
    const body = shell.value?.querySelector<HTMLElement>('.main > .view')
    const keyframes =
      view !== oldView ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: `translateX(${anchor > oldAnchor ? 16 : -16}px)` }, { opacity: 1, transform: 'none' }]
    body?.animate?.(keyframes, { duration: 180, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' })
  },
)

/** The detail panel keeps its column while it slides away, so the grid does not jump under it. */
const panelLeaving = ref(false)

/** Whether the editor flew into the saved event, which then needs no closing animation. */
const landed = ref(false)
const shell = ref<HTMLElement | null>(null)

/** The saved event on screen, once the copy has it (a few frames at most); null when it is not in view. */
async function landing(event: SyncedCalendarEvent): Promise<HTMLElement | null> {
  // Up to about half a second, by the clock: frames pause in a background tab, and the editor must not wait for them.
  const until = Date.now() + 500
  while (Date.now() < until) {
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 16))
    const shown = [...(shell.value?.querySelectorAll<HTMLElement>(`[data-key^="${CSS.escape(event.id)}:"]`) ?? [])]
    if (shown.length > 0) {
      return shown.find(inView) ?? null
    }
  }
  return null
}

function saved(didLand: boolean): void {
  landed.value = didLand
  status.value = 'Event saved.'
  closeEditor()
}

function closeEditor(): void {
  editor.value = null
  restored.value = undefined
}

// Deleting
async function deleteSelected(): Promise<void> {
  const occurrence = selected.value
  if (occurrence === null) return
  try {
    deleting.value = await calendar.complete(occurrence)
  } catch (error) {
    actionError.value = errorMessage(error)
  }
}
const deleting = ref<Occurrence | null>(null)
const deleteScopes = computed<EditScope[]>(() => (deleting.value === null ? [] : editScopes(deleting.value)))
async function confirmDelete(scope: EditScope, notify: boolean): Promise<void> {
  const occurrence = deleting.value
  if (occurrence === null) return
  busy.value = true
  actionError.value = null
  try {
    await calendar.remove(occurrence, occurrence.recurring ? scope : 'all', notify)
    status.value = 'Event deleted.'
    deleting.value = null
    selectedKey.value = null
  } catch (e) {
    actionError.value = errorMessage(e)
    deleting.value = null
  } finally {
    busy.value = false
  }
}

async function respond(occurrence: Occurrence, response: Response, onlyThis: boolean): Promise<void> {
  busy.value = true
  actionError.value = null
  try {
    await calendar.respond(occurrence, response, onlyThis)
    status.value = response === 'accepted' ? 'Accepted.' : response === 'tentative' ? 'Answered maybe.' : 'Declined.'
  } catch (e) {
    actionError.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}

async function toggle(calendarId: string, visible: boolean): Promise<void> {
  try {
    await calendar.setVisible(calendarId, visible)
  } catch (e) {
    status.value = errorMessage(e)
  }
}

/**
 * Shift J: the selected event's meeting opens in a new tab, or in the user's browser from the desktop app, as its Join
 * button does. A link without a Join button (core's canJoin refuses it) is not opened by the key either.
 */
function joinMeeting(url: string): void {
  actionError.value = null
  openMeeting(url).catch(() => (actionError.value = JOIN_FAILED))
}

/** T, J, K, 1 to 4, N, E and Esc, as the other shortcuts work: not while typing, writing, in a dialog or a menu. */
function onShortcut(event: KeyboardEvent): void {
  if (editor.value !== null || deleting.value !== null) return
  // Escape closes the calendar drawer first, wherever focus is (right after opening it is still on the toggle).
  if (event.key === 'Escape' && railOpen.value && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault()
    closeRail()
    return
  }
  if (!shortcutAllowed(event, compose.draft !== null && !compose.minimized)) return
  const key = event.key.toLowerCase()
  const view = VIEWS.find((entry) => entry.key === event.key)
  if (view !== undefined) {
    go(view.kind)
  } else if (key === 't') {
    today()
  } else if (key === 'j') {
    if (event.shiftKey) {
      const url = selected.value?.event.conference?.url
      if (url) joinMeeting(url)
    } else {
      step(1)
    }
  } else if (key === 'k') {
    step(-1)
  } else if (key === 'n') {
    newEvent()
  } else if (key === 'e' && selected.value !== null) {
    void edit()
  } else if (key === 'escape' && (selected.value !== null || selectedTodo.value !== null)) {
    closeDetail()
  } else {
    return
  }
  event.preventDefault()
}

function showDay(day: number): void {
  go('day', day)
}
function pickDay(day: number): void {
  go(calendar.view, day)
  if (railOpen.value) {
    closeRail()
  }
}

/**
 * Below 1100 px the rail (calendars to show, the month, the time zone) is a drawer the toolbar opens. Focus moves
 * into it on open and back to the toggle on close; it closes on Escape (wherever focus is), on a press beside it,
 * and once a day is picked in it.
 */
const railOpen = ref(false)
const railToggle = ref<HTMLButtonElement | null>(null)
async function openRail(): Promise<void> {
  railOpen.value = true
  await nextTick()
  document.querySelector<HTMLElement>('#calendar-rail button, #calendar-rail input, #calendar-rail a[href]')?.focus()
}
function closeRail(): void {
  railOpen.value = false
  railToggle.value?.focus()
}
function toggleRail(): void {
  if (railOpen.value) {
    closeRail()
  } else {
    void openRail()
  }
}
function closeRailOutside(event: MouseEvent): void {
  const target = event.target as Element | null
  if (railOpen.value && target !== null && !target.closest('#calendar-rail') && !railToggle.value?.contains(target)) {
    // Focus goes where the press went, not back to the toggle.
    railOpen.value = false
  }
}
// On the rail itself, for Escape on one of its checkboxes, which the window shortcuts leave alone.
function closeRailOnEscape(event: KeyboardEvent): void {
  if (railOpen.value) {
    event.stopPropagation()
    closeRail()
  }
}
// In the capture phase: a press on the macOS app's title strip is stopped at the document by Tauri's drag handling.
onMounted(() => document.addEventListener('mousedown', closeRailOutside, true))
onBeforeUnmount(() => document.removeEventListener('mousedown', closeRailOutside, true))
</script>

<template>
  <div ref="shell" class="calendar-shell" :class="{ detail: selected !== null || selectedTodo !== null || panelLeaving }">
    <CalendarRail
      id="calendar-rail"
      class="rail"
      :class="{ open: railOpen }"
      @keydown.esc="closeRailOnEscape"
      :anchor="calendar.anchor"
      :today="calendar.today"
      :shown="shownRange"
      :calendars="calendar.calendars"
      :accounts="mail.accounts"
      :zone="calendar.zone"
      :now="calendar.now"
      @pick="pickDay"
      @month="(month) => go(calendar.view, month)"
      @toggle="toggle"
    />

    <main class="main" aria-labelledby="calendar-title">
      <!-- In the desktop shell the title and these actions are in the title strip (FrameTitle, FrameTools). -->
      <header class="toolbar">
        <FrameTools>
          <FrameCapsule><button type="button" class="button button-quiet" @click="today">Today <KeyShortcut keys="T" /></button></FrameCapsule>
          <FrameCapsule>
            <button type="button" class="button button-quiet icon" aria-label="Previous" @click="step(-1)"><AppIcon name="back" :size="16" /></button>
            <button type="button" class="button button-quiet icon" aria-label="Next" @click="step(1)"><AppIcon name="next" :size="16" /></button>
          </FrameCapsule>
        </FrameTools>
        <FrameTitle id="calendar-title">{{ title }} <span v-if="subtitle" class="subtitle">{{ subtitle }}</span></FrameTitle>
        <span class="spacer" />
        <FrameTools>
          <FrameCapsule>
            <button ref="railToggle" type="button" class="button button-quiet rail-toggle" aria-controls="calendar-rail" :aria-expanded="railOpen ? 'true' : 'false'" @click="toggleRail">
              Calendars <span v-if="calendar.unanswered.length > 0" class="count"><span class="visually-hidden">, </span>{{ calendar.unanswered.length }} to answer</span>
            </button>
          </FrameCapsule>
          <SegmentedControl label="View" :options="VIEWS.map((entry) => ({ value: entry.kind, label: entry.label }))" :selected="calendar.view" @choose="(kind) => go(kind)" />
          <button type="button" class="button button-primary" @click="newEvent()"><AppIcon name="plus" :size="16" /> New event <KeyShortcut keys="N" /></button>
        </FrameTools>
      </header>

      <p v-if="calendar.notice" class="empty" role="status">{{ calendar.notice }}</p>
      <p v-if="linkNotice" class="empty link-notice" role="status">{{ linkNotice }}</p>
      <CalendarAccessNotices v-if="mail.ready" :accounts="mail.accounts" :calendars="calendar.calendars" />

      <TimeGrid
        v-if="calendar.view === 'day' || calendar.view === 'week'"
        :key="calendar.view"
        class="view"
        :days="calendar.days"
        :occurrences="calendar.occurrences"
        :todo-blocks="calendar.todoBlocks"
        :zone="calendar.zone"
        :now="calendar.now"
        :today="calendar.today"
        :calendars="calendar.calendar"
        :selected-key="selectedKey"
        @open="open"
        @open-todo="open"
        @create="newEvent"
      />
      <MonthGrid
        v-else-if="calendar.view === 'month'"
        class="view"
        :days="calendar.days"
        :month="calendar.anchor"
        :occurrences="calendar.occurrences"
        :todo-blocks="calendar.todoBlocks"
        :zone="calendar.zone"
        :now="calendar.now"
        :today="calendar.today"
        :calendars="calendar.calendar"
        :selected-key="selectedKey"
        @open="open"
        @open-todo="open"
        @show-day="showDay"
        @create="newEvent"
      />
      <div v-else class="view agenda-view">
        <AgendaList
          :days="calendar.days"
          :occurrences="calendar.occurrences"
          :todo-blocks="calendar.todoBlocks"
          :zone="calendar.zone"
          :now="calendar.now"
          :today="calendar.today"
          :calendars="calendar.calendar"
          :selected-key="selectedKey"
          @open="open"
          @open-todo="open"
        />
        <aside v-if="calendar.unanswered.length > 0" class="pending" aria-labelledby="pending-title">
          <h2 id="pending-title">Needs your response <span class="count">{{ calendar.unanswered.length }}</span></h2>
          <ul>
            <li v-for="occurrence in calendar.unanswered" :key="occurrence.key" class="invite">
              <button type="button" class="invite-title" @click="open(occurrence)">{{ occurrence.event.summary || 'Untitled event' }}</button>
              <span class="when">{{ occurrenceWhen(occurrence, calendar.zone, calendar.today) }}</span>
              <span v-if="occurrence.event.organizer" class="from">From {{ occurrence.event.organizer.name || occurrence.event.organizer.address }}</span>
              <ResponseButtons :current="occurrence.event.selfResponse" :busy="busy" :label="`Answer ${occurrence.event.summary}`" @respond="(r) => respond(occurrence, r, false)" />
            </li>
          </ul>
          <p class="hint">Answering sends your response to the organizer.</p>
        </aside>
      </div>
      <p class="visually-hidden" role="status" aria-live="polite">{{ status }}</p>
    </main>

    <Transition name="panel" mode="out-in" @before-leave="panelLeaving = true" @after-leave="panelLeaving = false" @after-enter="focusLinkedTitle">
      <EventDetail
        v-if="selected"
        class="detail-panel"
        :occurrence="selected"
        :calendar="calendar.calendar(selected.event.calendarId)"
        :zone="calendar.zone"
        :now="calendar.now"
        :busy="busy"
        :error="actionError"
        :clock="auth.serverNow"
        :own-link="meetingApps.preferences?.ownLink ?? null"
        @close="closeDetail"
        @edit="edit"
        @delete="deleteSelected"
        @respond="(response, onlyThis) => respond(selected!, response, onlyThis)"
      />
      <TodoBlockDetail
        v-else-if="selectedTodo"
        class="detail-panel"
        :block="selectedTodo"
        :zone="calendar.zone"
        :now="calendar.now"
        :busy="busy"
        :error="actionError"
        @close="closeDetail"
        @plan="onTodo('plan')"
        @unplan="onTodo('unplan')"
        @done="onTodo('done')"
      />
    </Transition>

    <Transition name="layer" :css="!landed" @after-leave="landed = false">
      <EventEditor v-if="editor" :target="editor" :landing="landing" :restore="restored" @close="closeEditor" @saved="saved" />
    </Transition>
    <Transition name="layer">
      <ScopeDialog
        v-if="deleting"
        :scopes="deleteScopes"
        :title="`Delete ${deleting.event.summary || 'this event'}?`"
        :busy="busy"
        :notify-count="deleting.event.attendees.length"
        @confirm="confirmDelete"
        @cancel="deleting = null"
      />
    </Transition>
  </div>
</template>

<style scoped>
.calendar-shell {
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  height: 100%;
  min-height: 0;
}
.calendar-shell.detail {
  grid-template-columns: 248px minmax(0, 1fr) 340px;
}
.main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
/* The desktop shell shows this toolbar in its title strip. */
.frame-shell .toolbar {
  display: none;
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  -webkit-backdrop-filter: var(--glass-material);
  backdrop-filter: var(--glass-material);
  box-shadow: var(--glass-edge);
}
.toolbar h1 {
  margin: 0 0 0 8px;
  font: 700 20px/26px var(--font-display);
}
.subtitle {
  margin-left: 6px;
  font: 500 13px var(--font-ui);
  color: var(--ink-3);
}
.spacer {
  flex: 1;
}
.icon {
  width: 36px;
  padding: 0;
}
/* Only where the rail is a drawer (below 1100 px). */
.rail-toggle {
  display: none;
}
.view {
  flex: 1;
  min-height: 0;
}
.empty {
  margin: 0;
  padding: 12px 16px;
  color: var(--ink-2);
}
.agenda-view {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
}
.pending {
  width: 320px;
  padding: 16px;
  border-left: 1px solid var(--line);
  background: var(--surface);
  overflow-y: auto;
}
.pending h2 {
  margin: 0 0 12px;
  font: 700 15px var(--font-display);
}
.count {
  margin-left: 4px;
  color: var(--ink-3);
}
.pending ul {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.invite {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.invite-title {
  padding: 0;
  border: 0;
  background: none;
  font: 600 14px var(--font-ui);
  text-align: left;
  cursor: pointer;
}
.when,
.from,
.hint {
  font-size: 12px;
  color: var(--ink-2);
}

/* Next to the app's sidebar, an open event takes too much of the week below this width: it lies over the week instead. */
/* Calendars shows only where the rail folds away (below 1100 px), and its capsule in the title strip with it. */
@media (min-width: 1101px) {
  :global(.frame-capsule:has(> .rail-toggle)) {
    display: none;
  }
}
@media (max-width: 1360px) {
  .calendar-shell.detail {
    grid-template-columns: 248px minmax(0, 1fr);
  }
  .detail-panel {
    position: fixed;
    /* Below the macOS app's title bar strip, so the panel's buttons take clicks instead of dragging the window. */
    inset: var(--titlebar, 0px) 0 0 auto;
    z-index: 40;
    box-shadow: var(--raised);
  }
}

@media (max-width: 1100px) {
  .calendar-shell,
  .calendar-shell.detail {
    grid-template-columns: minmax(0, 1fr);
  }
  /* The rail becomes a drawer over the page, opened from the toolbar. */
  .rail {
    display: none;
  }
  .rail.open {
    position: fixed;
    /* Below the macOS app's title bar strip, so the drawer takes clicks instead of dragging the window. */
    inset: var(--titlebar, 0px) auto 0 0;
    z-index: 40;
    display: flex;
    width: min(300px, calc(100vw - 32px));
    background: var(--surface);
    box-shadow: var(--raised);
  }
  .rail-toggle {
    display: inline-flex;
  }
  /* The invitations to answer go under the agenda instead of beside it. */
  .agenda-view {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto;
  }
  .pending {
    width: auto;
    max-height: 40vh;
    border-left: 0;
    border-top: 1px solid var(--line);
  }
}
/* Touch size on a phone for the drawer's toggle. */
@media (max-width: 760px) {
  .rail-toggle {
    min-height: 44px;
  }
}
</style>
