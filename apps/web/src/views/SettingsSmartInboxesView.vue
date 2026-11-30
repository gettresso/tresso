<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { verdictLabel, type SenderRule, type SyncedSmartInbox } from '@tresso/core'
import { serverSaid } from '@/api/errors'
import { useBatchesStore } from '@/stores/batches'
import { useMailStore } from '@/stores/mail'
import { useSmartInboxesStore } from '@/stores/smartInboxes'
import AttentionRow from '@/components/AttentionRow.vue'
import ListRow from '@/components/ListRow.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import SmartInboxMark from '@/components/SmartInboxMark.vue'

const store = useSmartInboxesStore()
const mail = useMailStore()
const batches = useBatchesStore()

/** The two lists of the SmartInboxList board; a list without rows is not drawn (no smart inbox of your own yet). */
const groups = computed(() =>
  [
    { id: 'builtin', label: 'Built in', rows: store.smartInboxes.filter((s) => s.builtin !== null) },
    { id: 'own', label: 'Your own', rows: store.smartInboxes.filter((s) => s.builtin === null) },
  ].filter((group) => group.rows.length > 0),
)

const rules = ref<SenderRule[] | null>(null)
const rulesFailed = ref(false)
/** The remembered senders being forgotten right now, by rule id. */
const forgetting = reactive(new Set<string>())
/** Why forgetting a remembered sender failed, by rule id, shown on that sender's row until it is tried again. */
const forgetErrors = reactive(new Map<string, string>())
const remembered = ref<HTMLElement | null>(null)

const BUILTIN_DESCRIPTIONS: Record<NonNullable<SyncedSmartInbox['builtin']>, string> = {
  todo: 'Mail that asks you to act',
  informational: 'Good to know, nothing to do',
  notification: 'Automated messages from apps and services',
  advertise: 'Newsletters, offers and other bulk mail',
  spam: 'Junk, phishing and scams',
}

function description(smartInbox: SyncedSmartInbox): string {
  if (smartInbox.builtin !== null) {
    return BUILTIN_DESCRIPTIONS[smartInbox.builtin]
  }
  const count = smartInbox.includeSenders.length

  return smartInbox.instructions.trim() || (count === 1 ? '1 sender included' : `${count} senders included`)
}

/** The quiet meta of a row: the verdict, and whether the mail waits for the next batch ("Know, in batches"). */
function meta(smartInbox: SyncedSmartInbox): string {
  return smartInbox.batchDelivery ? `${verdictLabel(smartInbox.verdict)}, in batches` : verdictLabel(smartInbox.verdict)
}

function smartInboxName(id: string): string {
  return store.smartInboxes.find((s) => s.id === id)?.name ?? 'a deleted smart inbox'
}

/** Where a remembered sender goes: the smart inbox, and the verdict when the rule sets one ("Invoices, Do"). */
function target(rule: SenderRule): string {
  const name = smartInboxName(rule.smartInboxId)

  return rule.verdict ? `${name}, ${verdictLabel(rule.verdict)}` : name
}

async function loadRules(): Promise<void> {
  rulesFailed.value = false
  try {
    rules.value = await store.senderRules()
  } catch {
    rulesFailed.value = true
  }
}

/** The row of a remembered sender, found by its rule id. */
function ruleRow(id: string): HTMLElement | undefined {
  return Array.from(remembered.value?.querySelectorAll<HTMLElement>('[data-rule-id]') ?? []).find((row) => row.dataset.ruleId === id)
}

/**
 * Once a row is gone, focus moves to the Forget button that took its place (or the one above it when it was the last),
 * and to the empty list when nothing is left, so it never drops to the page.
 */
async function focusAfterForget(index: number): Promise<void> {
  await nextTick()
  const buttons = remembered.value?.querySelectorAll<HTMLButtonElement>('.forget') ?? []
  const next = buttons[Math.min(index, buttons.length - 1)]
  if (next !== undefined) {
    next.focus()
    return
  }
  remembered.value?.querySelector<HTMLElement>('.empty')?.focus()
}

/** Why a Forget failed: the server's own words when its answer carried them, otherwise one plain sentence. */
function forgetFailure(error: unknown): string {
  return serverSaid(error) ?? 'This sender could not be forgotten. Try again in a moment.'
}

async function forget(rule: SenderRule): Promise<void> {
  if (forgetting.has(rule.id)) {
    return
  }
  forgetting.add(rule.id)
  forgetErrors.delete(rule.id)
  try {
    await store.forgetSenderRule(rule.id)
    const index = rules.value?.findIndex((candidate) => candidate.id === rule.id) ?? -1
    // Focus follows only when it is still on this row: a user who moved on while the request ran keeps their place.
    const hadFocus = ruleRow(rule.id)?.contains(document.activeElement) ?? false
    rules.value = rules.value?.filter((candidate) => candidate.id !== rule.id) ?? null
    if (hadFocus) {
      await focusAfterForget(Math.max(index, 0))
    }
  } catch (e) {
    forgetErrors.set(rule.id, forgetFailure(e))
  } finally {
    forgetting.delete(rule.id)
  }
}

onMounted(() => {
  void loadRules()
  void batches.load()
})
</script>

<template>
  <section class="smart-inboxes">
    <header class="header">
      <div class="heading">
        <h2>Smart inboxes</h2>
        <p>They group your mail across all accounts. Changes apply to new mail and the last 30 days.</p>
      </div>
      <RouterLink :to="{ name: 'settings-smart-inbox', params: { smartInboxId: 'new' } }" class="button button-primary new">New smart inbox</RouterLink>
    </header>

    <p v-if="!mail.ready" class="state loading" role="status"><LogoLoader /> Loading smart inboxes…</p>

    <template v-else>
      <section v-for="group in groups" :key="group.id" class="group" :aria-labelledby="`smart-inboxes-${group.id}`">
        <h3 :id="`smart-inboxes-${group.id}`" class="label">{{ group.label }}</h3>
        <div role="list" class="card">
          <ListRow v-for="smartInbox in group.rows" :key="smartInbox.id">
            <template #mark>
              <span class="tile"><SmartInboxMark :smart-inbox="smartInbox" /></span>
            </template>
            <template #title><span dir="auto">{{ smartInbox.name }}</span></template>
            <template #line><span dir="auto">{{ description(smartInbox) }}</span></template>
            <template #meta>{{ meta(smartInbox) }}</template>
            <template #action>
              <RouterLink :to="{ name: 'settings-smart-inbox', params: { smartInboxId: smartInbox.id } }" class="button row-button" :aria-label="`Edit ${smartInbox.name}`">
                Edit
              </RouterLink>
            </template>
          </ListRow>
        </div>
      </section>

      <p class="batches">
        <template v-if="batches.timesLabel">Batches arrive at {{ batches.timesLabel }}. </template>
        <RouterLink :to="{ name: 'settings-batches' }" class="link">Change batch times</RouterLink>
      </p>

      <section ref="remembered" class="group" aria-labelledby="smart-inboxes-remembered">
        <div class="section-head">
          <h3 id="smart-inboxes-remembered" class="label">Remembered senders</h3>
          <p class="line">When you move a conversation, Tresso remembers it for the sender.</p>
        </div>
        <AttentionRow v-if="rulesFailed" tone="danger" text="The remembered senders could not be loaded. Open this page again in a moment." />
        <p v-else-if="rules === null" class="state" role="status"><LogoLoader /> Loading remembered senders…</p>
        <div v-else-if="rules.length === 0" class="card">
          <p class="empty" tabindex="-1">Nothing remembered yet.</p>
        </div>
        <div v-else role="list" class="card">
          <ListRow v-for="rule in rules" :key="rule.id" :data-rule-id="rule.id">
            <template #title><span dir="auto">{{ rule.sender }}</span></template>
            <template #line><span dir="auto">{{ target(rule) }}</span></template>
            <template #action>
              <button
                type="button"
                class="button row-button forget"
                :aria-disabled="forgetting.has(rule.id) ? 'true' : undefined"
                :aria-label="`Forget ${rule.sender}`"
                @click="forget(rule)"
              >
                Forget
              </button>
            </template>
            <AttentionRow v-if="forgetErrors.has(rule.id)" tone="danger" :text="forgetErrors.get(rule.id) ?? ''" />
          </ListRow>
        </div>
      </section>
    </template>
  </section>
</template>

<style scoped>
/* The shell gives this page its 960 column (a wide route in SettingsLayout); the page sets no width of its own. */
.smart-inboxes {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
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
.line,
.batches {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-2);
}
.new {
  flex-shrink: 0;
}
.state {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  color: var(--ink-2);
}
.loading {
  padding: 24px 4px;
}
.group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.section-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 4px 0;
}
/* The section label: 12/16, 600, in the second ink. */
.label {
  margin: 0;
  font-size: 12px;
  line-height: 16px;
  font-weight: 600;
  color: var(--ink-2);
}
.group > .label {
  padding: 8px 4px 0;
}
.section-head .line {
  padding: 0;
}
/* The card that holds rows of one kind (the List row board): paper, a hairline edge drawn inside, radius 14. */
.card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border-radius: var(--radius-panel);
  background: var(--paper);
  box-shadow: inset 0 0 0 1px var(--line);
}
/* The 36 tile behind the smart inbox's line icon, at the tile radius. */
.tile {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-card);
  background: var(--tile);
}
.batches {
  padding: 0 4px;
}
.link {
  color: var(--focus);
  font-weight: 600;
  text-decoration: none;
}
.link:hover {
  text-decoration: underline;
}
.empty {
  margin: 0;
  padding: 20px 16px;
  font-size: 14px;
  line-height: 20px;
  color: var(--ink-2);
}
.empty:focus {
  outline: none;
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
.row-button[aria-disabled='true'] {
  opacity: 0.6;
  cursor: default;
}
</style>
