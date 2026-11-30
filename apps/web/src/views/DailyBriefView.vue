<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { briefProgress, briefSender, groupBrief, threadsToNote, type BriefEntry, type BriefGrouping, type BriefView } from '@tresso/core'
import { shortTime } from '@/mail/format'
import { useBriefActions } from '@/mail/useBriefActions'
import { shortcutAllowed } from '@/mail/useMessageActions'
import { useBriefStore } from '@/stores/brief'
import { useComposeStore } from '@/stores/compose'
import { useMailStore } from '@/stores/mail'
import AppIcon from '@/components/AppIcon.vue'
import AttentionRow from '@/components/AttentionRow.vue'
import SenderAvatar from '@/components/SenderAvatar.vue'
import KeyShortcut from '@/components/KeyShortcut.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import FrameTitle from '@/components/FrameTitle.vue'
import FrameTools from '@/components/FrameTools.vue'

const mail = useMailStore()
const brief = useBriefStore()
const compose = useComposeStore()
const route = useRoute()
const actions = useBriefActions()

const GROUPING_KEY = 'tresso.brief.grouping'

/** What the page says instead of a list; also what is said once a brief that could not be read comes after all. */
const NO_LONGER_HERE = 'This brief is no longer here. Tresso keeps the last two weeks of briefs.'
const NO_BRIEF_YET = 'No brief yet. Once a day, mail that is good to know but asks nothing of you is gathered here, so it stays out of the way until then.'
const GONE = 'Everything in this brief is gone from this device.'

const briefId = computed(() => (typeof route.params.briefId === 'string' ? route.params.briefId : null))
/** The brief the page is about: the one in the address, else the newest. */
const wanted = computed(() => briefId.value ?? mail.dailyBriefs[0]?.id ?? null)
const view = ref<BriefView | null>(null)
const loaded = ref(false)
/**
 * The brief whose newest read failed, or null. The red row shows only while the page is about that brief, so a brief
 * opened since never shows the failure of the one before; it loads instead.
 */
const failedBriefId = ref<string | null>(null)
const failed = computed(() => failedBriefId.value !== null && failedBriefId.value === wanted.value)
/** Try again is reading the brief: the row is busy until a read of it ends, and AttentionRow ignores a press meanwhile. */
const retrying = ref(false)
/** Try again failed as well: the row says so in other words, so the outcome is announced. */
const retryFailed = ref(false)
/** Said once when the red row goes because the brief could be read after all: what came in its place. */
const notice = ref('')
const grouping = ref<BriefGrouping>(readGrouping())

/**
 * The red row's sentence. The brief is read from the copy on this device, never from the server, so there are no words
 * of the server's own to show, and nothing about the connection. While Try again reads it is the first sentence again,
 * but the row is busy then, so that is not read out as a failure; a read that fails again says "still" as the row stops
 * being busy, so its polite status says the outcome after every press.
 */
const failureText = computed(() => (retryFailed.value && !retrying.value ? 'The brief still could not be loaded.' : 'The brief could not be loaded.'))

/** Counts the reads, so one that finishes after a newer one began changes nothing: not what is shown, nor the red row. */
let loads = 0

async function load(): Promise<void> {
  const load = ++loads
  const id = wanted.value
  let next: BriefView | null
  try {
    next = id === null ? null : await mail.dailyBrief(id)
  } catch (error) {
    console.error('Reading the brief failed', error)
    if (load === loads && id !== null) {
      showFailure(id)
    }
    return
  }
  if (load !== loads) {
    return
  }
  showBrief(next)
}

/**
 * Shows what a read found. When it takes the place of the red row, that is said once, and if Try again had the focus,
 * the focus goes to the page's title.
 */
function showBrief(next: BriefView | null): void {
  const resolved = failed.value
  const change = (): void => {
    view.value = next
    loaded.value = mail.ready
    failedBriefId.value = null
    retrying.value = false
    retryFailed.value = false
    if (resolved) {
      notice.value = shownInWords()
    }
  }
  if (resolved) {
    keepingFocus(change, () => document.getElementById('brief-title'))
  } else {
    change()
  }
  // Only the newest brief stops being new by being opened; looking at an older one leaves it new.
  if (next !== null && next.brief.id === mail.dailyBriefs[0]?.id) {
    brief.seen(next.brief.id)
  }
}

/**
 * The red row takes the place of the brief: what was on screen goes, as it may no longer be right. A failure that ends a
 * Try again turns the row's words into "still".
 */
function showFailure(id: string): void {
  keepingFocus(
    () => {
      view.value = null
      loaded.value = false
      failedBriefId.value = id
      notice.value = ''
      if (retrying.value) {
        retrying.value = false
        retryFailed.value = true
      }
    },
    () => document.getElementById('brief-failed')?.querySelector('button'),
  )
}

/** What now stands where the red row was, in the page's words; nothing while it loads, as that line says so itself. */
function shownInWords(): string {
  if (view.value !== null) {
    return view.value.entries.length > 0 ? 'The brief is loaded.' : GONE
  }
  if (!loaded.value) {
    return ''
  }
  return briefId.value !== null ? NO_LONGER_HERE : NO_BRIEF_YET
}

/**
 * Makes a change that may take away the element with the focus (Try again as the brief comes or another brief is asked
 * for, a button of the list as the red row takes its place). The focus then goes to `landing`, never to the page.
 */
function keepingFocus(change: () => void, landing: () => HTMLElement | null | undefined): void {
  const focused = document.activeElement
  change()
  if (!(focused instanceof HTMLElement) || focused === document.body) {
    return
  }
  void nextTick(() => {
    if (!focused.isConnected && (document.activeElement === null || document.activeElement === document.body)) {
      landing()?.focus()
    }
  })
}

/** Reads the brief again from the red row, which stays and is busy until a read of the brief ends. */
function retry(): void {
  retrying.value = true
  notice.value = ''
  void load()
}

// The brief follows the copy: a conversation noted here or on another device shows as noted at once.
watch(
  () => [briefId.value, mail.dailyBriefs, mail.conversations, mail.latestBrief, mail.ready],
  () => void load(),
  { immediate: true },
)
// Another brief (the address changed, or a newer one arrived): what Try again did and said was about the one before. A
// red row about that one goes with it, and the read that follows does not resolve it, so the focus is kept here: when
// Try again had it, it goes to the page's title.
watch(wanted, () => {
  keepingFocus(
    () => {
      retrying.value = false
      retryFailed.value = false
      notice.value = ''
    },
    () => document.getElementById('brief-title'),
  )
})
watch(grouping, (value) => {
  try {
    localStorage.setItem(GROUPING_KEY, value)
  } catch {
    // Without storage the choice lasts until the page closes.
  }
})

onMounted(() => {
  brief.load().catch(() => {
    // The next brief time is only a hint below the list; the brief itself comes from the copy.
  })
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

const entries = computed(() => view.value?.entries ?? [])
const groups = computed(() => groupBrief(entries.value, grouping.value, mail.smartInboxes))
const progress = computed(() => briefProgress(entries.value))
const accountCount = computed(() => new Set(entries.value.map((entry) => entry.conversation.mailAccountId)).size)
const accountNames = computed(() => new Map(mail.accounts.map((account) => [account.id, account.displayName])))
const progressText = computed(() => {
  const { noted, total } = progress.value
  if (total === 0) {
    return ''
  }
  return noted === total ? `All ${total} noted` : `${noted} of ${total} noted`
})
const madeAt = computed(() => {
  const created = view.value?.brief.createdAt
  if (created === undefined) {
    return null
  }
  const date = new Date(created)
  return {
    iso: created,
    day: date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }),
    time: date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
  }
})
const nextBrief = computed(() => {
  const next = brief.settings?.nextBriefAt
  if (brief.settings === null) {
    return null
  }
  if (next === null || next === undefined) {
    return 'The daily brief is off.'
  }
  const date = new Date(next)
  return `The next brief arrives ${date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })} at ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}.`
})
/** The other briefs: not the one on screen, nor the one the red row is about. */
const earlier = computed(() => {
  const current = view.value?.brief.id ?? (failed.value ? wanted.value : null)
  return mail.dailyBriefs.filter((candidate) => candidate.id !== current)
})

function sender(entry: BriefEntry): { name: string | null; address: string } {
  return briefSender(entry.conversation) ?? { name: null, address: '' }
}

function senderLabel(entry: BriefEntry): string {
  const from = sender(entry)
  return from.name?.trim() || from.address || 'Unknown sender'
}

function smartInboxName(smartInboxId: string | null): string {
  return mail.smartInboxes.find((smartInbox) => smartInbox.id === smartInboxId)?.name ?? 'another smart inbox'
}

function noteAll(): void {
  const left = threadsToNote(entries.value)
  if (left.length > 0) {
    void actions.note(left)
  }
}

function onKey(event: KeyboardEvent): void {
  if (event.key !== 'K' || !event.shiftKey || !shortcutAllowed(event, compose.draft !== null && !compose.minimized)) {
    return
  }
  event.preventDefault()
  noteAll()
}

function readGrouping(): BriefGrouping {
  try {
    return localStorage.getItem(GROUPING_KEY) === 'sender' ? 'sender' : 'smartInbox'
  } catch {
    return 'smartInbox'
  }
}

function briefLabel(createdAt: string): string {
  return new Date(createdAt).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}
</script>

<template>
  <div class="shell">
    <main class="main">
      <section class="panel" aria-labelledby="brief-title">
        <header class="header">
          <div class="heading">
            <span class="kind"><AppIcon name="know" :size="16" />Mail to just know</span>
            <!-- Focusable from code only: where the focus goes when Try again leaves as the brief comes. -->
            <FrameTitle id="brief-title" tabindex="-1">Daily brief</FrameTitle>
            <span v-if="madeAt" class="made">
              <time :datetime="madeAt.iso">Brief for {{ madeAt.day }}, made at {{ madeAt.time }}</time>
              from {{ entries.length === 1 ? '1 conversation' : `${entries.length} conversations` }}
              across {{ accountCount === 1 ? '1 account' : `${accountCount} accounts` }}
            </span>
          </div>
          <!-- In the desktop shell these are in the title strip (FrameTools). -->
          <div v-if="entries.length > 0" class="header-actions">
            <FrameTools>
              <span class="progress" role="status">{{ progressText }}</span>
              <button type="button" class="button button-primary mark-all" :disabled="actions.busy.value || progress.noted === progress.total" @click="noteAll">
                Mark all noted <KeyShortcut keys="Shift+K" />
              </button>
            </FrameTools>
          </div>
        </header>

        <div class="body">
          <div class="info">
            <AppIcon name="know" :size="16" />
            <span class="info-text">Nothing below asks anything of you. If one does, choose "Needs me" and it moves to To do.</span>
            <RouterLink :to="{ name: 'settings-brief' }" class="info-link">Brief settings</RouterLink>
          </div>

          <p class="visually-hidden" role="status">{{ notice }}</p>

          <!--
            A read that failed, in the place of the brief. Busy while Try again reads, the row too, so its first words
            meanwhile are not read out as a failure; every failure after a press says "still", so each one is announced.
          -->
          <AttentionRow
            v-if="failed"
            id="brief-failed"
            tone="danger"
            :text="failureText"
            action="Try again"
            :busy="retrying"
            :aria-busy="retrying ? 'true' : undefined"
            @act="retry"
          />
          <p v-else-if="!loaded && view === null" class="empty" role="status"><LogoLoader /> Loading the brief…</p>
          <p v-else-if="view === null && briefId !== null" class="empty">{{ NO_LONGER_HERE }}</p>
          <div v-else-if="view === null" class="empty">
            <p>{{ NO_BRIEF_YET }}</p>
            <p v-if="nextBrief">{{ nextBrief }}</p>
          </div>
          <p v-else-if="entries.length === 0" class="empty">{{ GONE }}</p>

          <template v-if="entries.length > 0">
            <div class="toolbar">
              <SegmentedControl
                label="Group the brief"
                mode="radio"
                :options="[
                  { value: 'smartInbox', label: 'Per smart inbox' },
                  { value: 'sender', label: 'Per sender' },
                ]"
                :selected="grouping"
                @choose="(value) => (grouping = value)"
              />
            </div>

            <section v-for="group in groups" :key="group.key" class="group" :aria-label="group.label">
              <h2 class="group-title">{{ group.label }} <span class="group-count">{{ group.entries.length }}</span></h2>
              <ul class="items">
                <li v-for="entry in group.entries" :key="entry.conversation.threadId" class="item" :class="{ done: entry.noted || entry.moved }">
                  <SenderAvatar :sender="sender(entry)" :size="32" />
                  <span class="text">
                    <span class="subject">{{ entry.conversation.subject || '(no subject)' }}</span>
                    <span v-if="entry.conversation.snippet" class="snippet">{{ entry.conversation.snippet }}</span>
                    <span class="meta">
                      <span class="from">{{ senderLabel(entry) }}</span>
                      <span>{{ accountNames.get(entry.conversation.mailAccountId) ?? '' }}</span>
                      <span>{{ shortTime(entry.conversation.lastMessageAt) }}</span>
                    </span>
                  </span>
                  <span class="item-actions">
                    <template v-if="entry.moved">
                      <span class="moved-chip">Moved to {{ smartInboxName(entry.conversation.smartInboxId) }}</span>
                      <RouterLink :to="{ name: 'unified-thread', params: { threadId: entry.conversation.threadId } }" class="button open">Open</RouterLink>
                    </template>
                    <template v-else-if="entry.noted">
                      <span class="noted-chip"><AppIcon name="do" :size="14" />Noted</span>
                      <button
                        v-if="actions.undoable.value.has(entry.conversation.threadId)"
                        type="button"
                        class="button button-quiet"
                        :disabled="actions.busy.value"
                        @click="actions.undo([entry.conversation.threadId])"
                      >
                        Undo
                      </button>
                    </template>
                    <template v-else>
                      <button type="button" class="button button-quiet" :disabled="actions.busy.value" @click="actions.needsMe(entry.conversation.threadId)">Needs me</button>
                      <RouterLink :to="{ name: 'unified-thread', params: { threadId: entry.conversation.threadId } }" class="button open">Open</RouterLink>
                      <button type="button" class="button noted" :disabled="actions.busy.value" @click="actions.note([entry.conversation.threadId])">
                        <AppIcon name="know" :size="14" />Noted
                      </button>
                    </template>
                  </span>
                </li>
              </ul>
            </section>

            <p class="footer">
              Noted emails are marked read and archived.<template v-if="nextBrief"> {{ nextBrief }}</template>
            </p>
          </template>

          <nav v-if="earlier.length > 0" class="earlier" aria-label="Earlier briefs">
            <span>Earlier briefs:</span>
            <RouterLink v-for="item in earlier" :key="item.id" :to="{ name: 'brief-edition', params: { briefId: item.id } }">{{ briefLabel(item.createdAt) }}</RouterLink>
          </nav>
        </div>
      </section>
    </main>
  </div>
</template>

<style scoped>
.frame-shell .header-actions {
  display: none;
}
.shell {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  height: 100%;
  min-height: 0;
}
.main {
  min-width: 0;
  min-height: 0;
  padding: 16px 16px 16px 0;
  display: flex;
}
.panel {
  flex: 1;
  min-width: 0;
  background: var(--surface);
  -webkit-backdrop-filter: var(--glass-material);
  backdrop-filter: var(--glass-material);
  box-shadow: var(--glass-edge);
  border-radius: var(--radius-panel);
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}
.header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 16px;
  padding: 24px 32px 18px;
  border-bottom: 1px solid var(--line);
}
.heading {
  flex: 1 1 320px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.kind {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--know);
}
h1 {
  margin: 0;
  font: 700 30px/36px var(--font-display);
}
.made,
.progress {
  font-size: 14px;
  color: var(--ink-2);
}
.progress {
  font-size: 13px;
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 12px;
}
.mark-all {
  height: 40px;
  padding: 0 16px;
  font-size: 14px;
  gap: 10px;
}
.body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 980px;
  width: 100%;
  box-sizing: border-box;
  padding: 20px 32px 28px;
}
.info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
  padding: 12px 16px;
  border: 1px solid color-mix(in srgb, var(--know) 30%, transparent);
  background: var(--know-soft);
  border-radius: var(--radius-card);
  color: var(--know);
}
.info-text {
  flex: 1 1 300px;
  font-size: 14px;
  line-height: 21px;
  color: var(--ink);
}
.info-link {
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  color: var(--focus);
}
.empty {
  margin: 0;
  color: var(--ink-2);
}
.empty p {
  margin: 0 0 8px;
}
.toolbar {
  display: flex;
  justify-content: flex-end;
}
.group-title {
  margin: 4px 0 8px;
  font-size: 14px;
  font-weight: 600;
}
.group-count {
  color: var(--ink-3);
  font-weight: 500;
}
.items {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
}
.item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
}
.item:last-child {
  border-bottom: 0;
}
.item.done {
  background: var(--ground);
}
.text {
  flex: 1 1 360px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.subject {
  font-size: 15px;
  line-height: 22px;
  font-weight: 600;
}
.snippet {
  font-size: 14px;
  line-height: 20px;
  color: var(--ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.done .subject,
.done .snippet {
  color: var(--ink-2);
  font-weight: 500;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 12px;
  color: var(--ink-2);
}
.from {
  font-weight: 600;
}
.item-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.item-actions .button {
  height: 32px;
  padding: 0 10px;
}
.open {
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--ink);
}
.noted {
  border: 1.5px solid var(--know);
  background: var(--know-soft);
  color: var(--know);
  gap: 6px;
}
.moved-chip {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--do-soft);
  color: var(--do);
  font-size: 12px;
  font-weight: 600;
}
.noted-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: var(--know-soft);
  color: var(--know);
  font-size: 12px;
  font-weight: 600;
}
.footer {
  margin: 0;
  font-size: 13px;
  color: var(--ink-2);
}
.earlier {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 13px;
  color: var(--ink-2);
}
.earlier a {
  color: var(--focus);
  font-weight: 600;
  text-decoration: none;
}

@media (max-width: 760px) {
  .main {
    padding: 0;
  }
  .panel {
    border-radius: 0;
  }
  .header,
  .body {
    padding-left: 16px;
    padding-right: 16px;
  }
}
</style>
