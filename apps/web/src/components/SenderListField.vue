<script setup lang="ts">
import { ref } from 'vue'
import { normalizeSenderPattern } from '@tresso/core'
import AppIcon from '@/components/AppIcon.vue'

/**
 * A list of addresses and @domains as removable chips, with an input that adds on Enter, comma or leaving it.
 *
 * `locked` (while the form around it saves) keeps it readable and focusable but lets nothing change: the input is read
 * only, typing, a paste or a drop, Enter, a comma, Backspace and the chips' Remove do nothing, and what was typed before
 * stays in the input without being added, also when the input is left, so it can be added once the lock is gone. The
 * Remove buttons stay in the tab order with aria-disabled; `lockedDescribedBy` is the id of the sentence that says why.
 */
const props = defineProps<{ id: string; modelValue: string[]; invalid?: boolean; describedBy?: string; locked?: boolean; lockedDescribedBy?: string }>()
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>()

const draft = ref('')

/** What was typed; while locked the input shows the kept draft again. */
function typed(event: Event): void {
  const input = event.target as HTMLInputElement
  if (props.locked) {
    input.value = draft.value
    return
  }
  draft.value = input.value
}

/** A paste or a drop while locked: refused, so it never reaches the input. */
function refuse(event: Event): void {
  if (props.locked) {
    event.preventDefault()
  }
}

function add(): void {
  if (props.locked) {
    return
  }
  const entries = draft.value
    .split(/[\s,;]+/)
    .map(normalizeSenderPattern)
    .filter((entry) => entry !== '' && !props.modelValue.includes(entry))
  draft.value = ''
  if (entries.length > 0) {
    emit('update:modelValue', [...props.modelValue, ...new Set(entries)])
  }
}

/** Adds what is typed (the form calls it before it saves, so a draft is saved with it); nothing while locked. */
defineExpose({ commit: add })

function remove(entry: string): void {
  if (props.locked) {
    return
  }
  emit(
    'update:modelValue',
    props.modelValue.filter((candidate) => candidate !== entry),
  )
}

function keydown(event: KeyboardEvent): void {
  if (props.locked) {
    // Enter would otherwise send the form around it, and a comma would be typed: neither while locked.
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
    }
    return
  }
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault()
    add()
    return
  }
  if (event.key === 'Backspace' && draft.value === '' && props.modelValue.length > 0) {
    remove(props.modelValue[props.modelValue.length - 1]!)
  }
}
</script>

<template>
  <div class="senders" :class="{ invalid, locked }">
    <span v-for="entry in modelValue" :key="entry" class="chip">
      {{ entry }}
      <button
        type="button"
        class="remove"
        :aria-label="`Remove ${entry}`"
        :aria-disabled="locked ? 'true' : undefined"
        :aria-describedby="locked ? lockedDescribedBy : undefined"
        @click="remove(entry)"
      >
        <AppIcon name="close" :size="11" />
      </button>
    </span>
    <input
      :id="id"
      :value="draft"
      type="text"
      autocomplete="off"
      spellcheck="false"
      placeholder="Add sender or @domain"
      :readonly="locked"
      :aria-invalid="invalid ? 'true' : undefined"
      :aria-describedby="describedBy"
      @input="typed"
      @keydown="keydown"
      @paste="refuse"
      @drop="refuse"
      @blur="add"
    />
  </div>
</template>

<style scoped>
.senders {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  padding: 5px 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  background: var(--surface);
}
.senders:focus-within {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.senders.invalid {
  border-color: var(--danger);
}
/* Locked while the form saves: dimmed as every control that is unavailable. */
.senders.locked {
  opacity: 0.4;
}
.senders.locked .remove {
  cursor: default;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 2px 0 10px;
  border-radius: 999px;
  background: var(--ground);
  font: 400 12px var(--font-mono);
  color: var(--ink);
}
.remove {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-2);
  cursor: pointer;
}
input {
  flex: 1;
  min-width: 140px;
  height: 26px;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--ink);
  font: 400 13px var(--font-ui);
}
</style>
