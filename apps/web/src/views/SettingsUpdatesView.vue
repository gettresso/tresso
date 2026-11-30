<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useUpdatesStore } from '@/stores/updates'
import AppIcon from '@/components/AppIcon.vue'
import AttentionRow from '@/components/AttentionRow.vue'
import ListRow from '@/components/ListRow.vue'

/**
 * The desktop app's version and one row that says where its updates stand (the SettingsUpdates board). Windows and
 * Linux check, download and install here; on macOS the system's update window does that, and "Check for updates"
 * opens it. A build that does not update itself only says so.
 *
 * The ink button is the action that matters most at the moment: "Install and relaunch" or "Restart to update" in the
 * row while a release is on offer or downloaded and while what it started is under way, "Check for updates" in the
 * header otherwise, the other one quiet.
 * Buttons that are busy stay in place with aria-disabled, so the focus of the one just pressed never drops to the
 * page, and a press while busy does nothing.
 */
const updates = useUpdatesStore()

const COULD_NOT_CHECK = 'Tresso could not check for updates. Check your connection and try again.'

/** A check or an install this page started and that has not finished yet. */
const checkPending = ref(false)
const installPending = ref(false)
type Row = { icon: 'clock' | 'do' | 'download' | 'spinner'; title: string; line: string | null }

const row = computed<Row>(() => {
  if (updates.channel === 'none') {
    return { icon: 'download', title: 'This build does not update itself', line: 'Install a release to get updates.' }
  }
  if (updates.phase === 'waiting') {
    const line =
      updates.waitingFor === 'sending'
        ? 'Tresso restarts once your message is on its way.'
        : updates.waitingFor === 'deleting'
          ? 'Tresso restarts once the draft is deleted.'
          : 'Tresso restarts once your files are attached.'
    return { icon: 'clock', title: 'The update is ready', line }
  }
  if (updates.installed !== null) {
    // Installed, only the restart into it failed: nothing on the page can finish it.
    return { icon: 'do', title: `Tresso ${updates.installed} is installed`, line: 'Quit and open Tresso to start it.' }
  }
  const idle: Row = { icon: 'clock', title: 'Tresso checks for updates by itself', line: 'Every few hours, and it asks before it installs one.' }
  if (updates.channel === 'sparkle') {
    // The Mac updater checks every six hours (SUScheduledCheckInterval), but whether it asks first is the user's
    // choice in its window, so the line does not claim it does.
    return { ...idle, line: 'Every few hours.' }
  }
  const found = updates.update?.version
  switch (updates.phase) {
    case 'checking':
      return { icon: 'spinner', title: 'Checking…', line: 'This takes a moment.' }
    case 'latest':
      // The store looks again every six hours (CHECK_EVERY_MS).
      return { icon: 'do', title: 'Tresso is up to date', line: 'It checks again by itself every few hours.' }
    case 'available':
    case 'failed':
      // A failed download or install keeps its release on offer, so the row's button tries again.
      return found === undefined ? idle : { icon: 'download', title: `Tresso ${found} is available`, line: 'Installing takes a moment and starts Tresso again.' }
    case 'downloading':
    case 'installing':
      return found === undefined ? idle : { icon: 'download', title: `Tresso ${found} is available`, line: 'It is being downloaded and installed.' }
    case 'ready':
      return found === undefined ? idle : { icon: 'download', title: `Tresso ${found} is downloaded`, line: 'Restart Tresso to start it.' }
    default:
      return idle
  }
})

/** Windows and Linux: the row's button, from the moment a release is on offer until Tresso restarts into it. */
const action = computed<{ label: string; on: boolean } | null>(() => {
  if (updates.channel !== 'tauri' || updates.update === null || updates.installed !== null) {
    return null
  }
  switch (updates.phase) {
    case 'available':
    case 'failed':
      return { label: 'Install and relaunch', on: !installPending.value }
    case 'downloading':
      return { label: 'Install and relaunch', on: false }
    case 'ready':
      return { label: 'Restart to update', on: !installPending.value }
    // While a message, a draft or files are on their way, nothing here may restart Tresso.
    case 'waiting':
    case 'installing':
      return { label: 'Restart to update', on: false }
    default:
      return null
  }
})

/**
 * The row's button is the ink one whenever it is drawn: a release on offer (again, after a failure) or downloaded, and
 * while what it started is under way, so the ink does not jump away from the button just pressed.
 */
const actionInk = computed(() => action.value !== null)

const section = ref<HTMLElement | null>(null)
const heading = ref<HTMLElement | null>(null)

// The installed state has no buttons: the one that had focus goes, so focus moves to the heading instead of the page.
watch(
  () => updates.installed,
  async (now, before) => {
    if (now === null || before !== null || section.value === null || !section.value.contains(document.activeElement)) {
      return
    }
    await nextTick()
    heading.value?.focus()
  },
)

const checkBusy = computed(
  () =>
    checkPending.value ||
    installPending.value ||
    updates.phase === 'checking' ||
    updates.phase === 'downloading' ||
    updates.phase === 'waiting' ||
    updates.phase === 'installing',
)

const percent = computed(() => (updates.progress === null ? null : Math.round(updates.progress * 100)))

/**
 * A failed check in the board's words; every other error in its own. A failed restart after the install is the row's
 * own state ("is installed"): its message only adds the system's technical reason, so no red row repeats it.
 */
const errorText = computed(() => {
  switch (updates.errorKind) {
    case null:
      return null
    case 'check':
      return COULD_NOT_CHECK
    case 'restart':
      return null
    default:
      return updates.error
  }
})

async function check(): Promise<void> {
  if (checkBusy.value) {
    return
  }
  checkPending.value = true
  try {
    await updates.checkNow(true)
  } finally {
    checkPending.value = false
  }
}

async function install(): Promise<void> {
  if (action.value === null || !action.value.on) {
    return
  }
  installPending.value = true
  try {
    await updates.install()
  } finally {
    installPending.value = false
  }
}
</script>

<template>
  <section ref="section" class="updates">
    <header class="header">
      <div class="heading">
        <h2 ref="heading" tabindex="-1">Updates</h2>
        <p v-if="updates.version">You have Tresso {{ updates.version }}.</p>
      </div>
      <button
        v-if="updates.channel !== 'none' && updates.installed === null"
        type="button"
        class="button check"
        :class="actionInk ? 'button-quiet' : 'button-primary'"
        :aria-disabled="checkBusy ? 'true' : undefined"
        @click="check"
      >
        Check for updates
      </button>
    </header>

    <div role="list" aria-label="Update" class="card">
      <ListRow>
        <template #mark>
          <span class="tile">
            <svg v-if="row.icon === 'spinner'" class="spinner" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M12 3a9 9 0 019 9" />
            </svg>
            <AppIcon v-else :name="row.icon" />
          </span>
        </template>
        <!-- The button sits beside the status here, not in the action slot, which lines up with the top of a text column. -->
        <template #text>
          <span class="body">
            <span role="status" class="status">
              <span class="title">{{ row.title }}</span>
              <span v-if="row.line" class="line">{{ row.line }}</span>
            </span>
            <button
              v-if="action"
              type="button"
              class="button row-button"
              :class="{ 'button-primary': actionInk }"
              :aria-disabled="action.on ? undefined : 'true'"
              @click="install"
            >
              {{ action.label }}
            </button>
          </span>
        </template>
        <div
          v-if="updates.channel === 'tauri' && updates.phase === 'downloading'"
          class="bar"
          role="progressbar"
          aria-label="Downloading"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="percent ?? undefined"
        >
          <span :class="{ unknown: percent === null }" :style="percent === null ? undefined : { width: `${percent}%` }" />
        </div>
        <AttentionRow v-if="errorText" tone="danger" :text="errorText" />
      </ListRow>
    </div>
  </section>
</template>

<style scoped>
.updates {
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
.header .button {
  flex-shrink: 0;
}
/* Quiet while the row holds the ink button: text only, in the ink as the boards draw a quiet head action. */
.check.button-quiet {
  padding: 0 12px;
  color: var(--ink);
}
/* Busy: it keeps its place and its focus, and a press does nothing. */
.button[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.button[aria-disabled='true']:active {
  transform: none;
}
.button-primary[aria-disabled='true']:hover {
  background: var(--ink);
}
.button-quiet[aria-disabled='true']:hover {
  background: transparent;
}
/* The card that holds the row (the List row board): paper, a hairline edge drawn inside, radius 14. */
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
.spinner {
  stroke: currentcolor;
  stroke-width: 2.4;
  stroke-linecap: round;
  animation: spin 0.9s linear infinite;
}
.spinner circle {
  stroke-opacity: 0.16;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.body {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 36px;
}
.status {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--ink);
}
.line {
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-2);
}
/* The one control of the row: 32 high, below the head's 36; outlined, or ink when it is the action of the moment. */
.row-button {
  flex-shrink: 0;
  align-self: center;
  height: 32px;
  padding: 0 12px;
}
.row-button:not(.button-primary) {
  border: 1px solid var(--line-strong);
  background: var(--paper);
  color: var(--ink);
}
.row-button:not(.button-primary, [aria-disabled='true']):hover {
  background: var(--ground);
}
.bar {
  height: 6px;
  border-radius: 999px;
  background: var(--tile);
  overflow: hidden;
}
.bar span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--ink-2);
  transition: width var(--motion-base) var(--ease-out);
}
.bar span.unknown {
  width: 30%;
  animation: indeterminate 1.2s ease-in-out infinite;
}
@keyframes indeterminate {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(340%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinner,
  .bar span.unknown {
    animation: none;
  }
  .bar span.unknown {
    width: 100%;
    opacity: 0.5;
  }
}
</style>
