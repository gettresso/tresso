<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'

/**
 * Asks before a form's unsaved changes go, in the page itself, as AccountCard asks before removing an account (not a
 * modal). Show it with `v-if` while useDiscardGuard's `asking` is true, with `v-bind="question"`. "Keep editing" has
 * the focus when it opens, and Escape means the same. Either answer gives the focus back to what had it before the
 * question opened (the item the user switched to, the link they followed); when nothing had it, or that element is
 * gone or hidden now, to the last element before the question the user can reach. So it never drops to the page.
 */
const props = withDefaults(
  defineProps<{
    /** What is being edited, as the user typed it: shown as text in its own direction. */
    name?: string | null
    /** A whole title of the page's own, such as "Discard this new signature?". */
    title?: string | null
  }>(),
  { name: null, title: null },
)

const emit = defineEmits<{ discard: []; keep: [] }>()

const id = useId()
const panel = ref<HTMLElement | null>(null)
const keepButton = ref<HTMLButtonElement | null>(null)

// Set up before the panel is in the page, so this is still what had the focus when the question was asked. A click
// does not focus a button or link in Safari and the macOS app, so there may be none.
const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Whether the user can reach the element: not disabled, hidden, inert, out of the layout or invisible. */
function reachable(element: HTMLElement): boolean {
  if (element.matches(':disabled') || element.closest('[hidden], [inert]') !== null) return false
  if (getComputedStyle(element).visibility === 'hidden') return false
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    if (getComputedStyle(at).display === 'none') return false
  }
  return true
}

/** The last element before the question that takes the focus: in a form, usually its Save or its last field. */
function before(element: HTMLElement): HTMLElement | null {
  const candidates = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (candidate) => !element.contains(candidate) && element.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_PRECEDING && reachable(candidate),
  )
  return candidates[candidates.length - 1] ?? null
}

function giveFocusBack(): void {
  const target = opener?.isConnected && reachable(opener) ? opener : panel.value ? before(panel.value) : null
  target?.focus()
}

function discard(): void {
  giveFocusBack()
  emit('discard')
}

function keep(): void {
  giveFocusBack()
  emit('keep')
}

onMounted(() => keepButton.value?.focus())
// Closed another way while the focus was in it (the form was saved meanwhile): the focus does not drop to the page.
onBeforeUnmount(() => {
  if (panel.value?.contains(document.activeElement)) giveFocusBack()
})
</script>

<template>
  <div ref="panel" class="confirm" role="alertdialog" :aria-labelledby="`${id}-title`" :aria-describedby="`${id}-line`" @keydown.esc.stop.prevent="keep">
    <p :id="`${id}-title`" class="title">
      <strong v-if="props.title" dir="auto">{{ props.title }}</strong>
      <strong v-else-if="props.name">Discard your changes to <span dir="auto">{{ props.name }}</span>?</strong>
      <strong v-else>Discard your changes?</strong>
    </p>
    <p :id="`${id}-line`">They were not saved.</p>
    <div class="actions">
      <button type="button" class="button button-danger" @click="discard">Discard changes</button>
      <button ref="keepButton" type="button" class="button button-quiet" @click="keep">Keep editing</button>
    </div>
  </div>
</template>

<style scoped>
/* As the confirmation under an account in Settings, Accounts. */
.confirm {
  padding: 14px;
  border: 1px solid var(--danger);
  border-radius: var(--radius-card);
  font-size: 14px;
  line-height: 20px;
  color: var(--ink);
}
.confirm p {
  margin: 0 0 8px;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
</style>
