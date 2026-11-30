<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useUpdatesStore } from '@/stores/updates'
import AppIcon from '@/components/AppIcon.vue'
import AttentionRow from '@/components/AttentionRow.vue'
import ListRow from '@/components/ListRow.vue'

/**
 * The desktop app's version and one row that says where its updates stand (the SettingsUpdates board). Windows and
 * Linux check, download and install here; on macOS the system's update window does that, and "Check for updates"
 * opens it. A build that does not update itself only says so.
 *
 * Buttons that are busy stay in place with aria-disabled, so the focus of the one just pressed never drops to the
 * page, and a press while busy does nothing.
 */
const updates = useUpdatesStore()

const COULD_NOT_CHECK = 'Tresso could not check for updates. Check your connection and try again.'

/** A check or an install this page started and that has not finished yet. */
const checkPending = ref(false)
const installPending = ref(false)
/** The error the last check from this page ended with: the board's sentence stands for it, not the raw cause. */
const checkError = ref<string | null>(null)

// Sync, so the error is known as the check's before the page draws it, and is not announced twice.
watch(
  () => updates.error,
  (error) => {
    if (checkPending.value && error !== null) {
      checkError.value = error
    }
  },
  { flush: 'sync' },
)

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
  const idle: Row = { icon: 'clock', title: 'Tresso checks for updates by itself', line: 'Every few hours, and it asks before it installs one.' }
  if (updates.channel === 'sparkle') {
    // The schedule is the Mac updater's own (every six hours), but whether it asks first is the user's choice in its
    // window, so no second line claims it does.
    return { ...idle, line: null }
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
  if (updates.channel !== 'tauri' || updates.update === null) {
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

const errorText = computed(() => {
  const error = updates.error
  if (error === null) {
    return null
  }
  // A failed check the user asked for is the only way to `failed` without a release on offer.
  if (error === checkError.value || (updates.phase === 'failed' && updates.update === null)) {
    return COULD_NOT_CHECK
  }
  return error
})

async function check(): Promise<void> {
  if (checkBusy.value) {
    return
  }
  checkPending.value = true
  checkError.value = null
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
  <section class="updates">
    <header class="header">
      <div class="heading">
        <h2>Updates</h2>
        <p v-if="updates.version">You have Tresso {{ updates.version }}.</p>
      </div>
      <button v-if="updates.channel !== 'none'" type="button" class="button button-primary" :aria-disabled="checkBusy ? 'true' : undefined" @click="check">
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
        <template #text>
          <span role="status" class="status">
            <span class="title">{{ row.title }}</span>
            <span v-if="row.line" class="line">{{ row.line }}</span>
          </span>
        </template>
        <template v-if="action" #action>
          <button type="button" class="button row-button" :aria-disabled="action.on ? undefined : 'true'" @click="install">{{ action.label }}</button>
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
.status {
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
/* The one control of the row: outlined, 32 high, below the head's 36. */
.row-button {
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  background: var(--paper);
  color: var(--ink);
}
.row-button:not([aria-disabled='true']):hover {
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
