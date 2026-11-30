<script setup lang="ts">
import AppIcon from '@/components/AppIcon.vue'

/**
 * What the user has to fix about the row it sits in (the Attention row board): one line that says what is wrong and one
 * button that fixes it. Orange (`warning`) when a part does not work, red (`danger`) when the thing itself stopped. The
 * text stays ink; only the icon and the tint carry the colour.
 *
 * Both tones are a polite `status`, the red one too (unlike the board): the row is drawn when the page loads, and an
 * `alert` would make a screen reader interrupt with every expired account on each visit to the page.
 *
 * `actionLabel`: the button's accessible name when several rows share the same button text ("Allow calendar access
 * for kim@company.example"). It starts with the visible text, so speech input finds the button by what it shows.
 *
 * `busy`: the button's action is running (a "Try again" while it reads). The button is drawn dimmed and carries
 * `aria-busy` and `aria-disabled`, never the `disabled` attribute, so it keeps focus; a press does nothing meanwhile.
 */
const props = withDefaults(defineProps<{ tone: 'warning' | 'danger'; text: string; action?: string; actionLabel?: string; busy?: boolean }>(), { busy: false })
const emit = defineEmits<{ act: [] }>()

function act(): void {
  if (props.busy) return
  emit('act')
}
</script>

<template>
  <div class="attention" :class="[props.tone, { bare: !props.action }]" role="status">
    <AppIcon class="icon" :name="props.tone === 'danger' ? 'error' : 'alert'" :size="16" />
    <span class="text">{{ props.text }}</span>
    <button
      v-if="props.action"
      type="button"
      class="button act"
      :aria-label="props.actionLabel"
      :aria-busy="props.busy ? 'true' : undefined"
      :aria-disabled="props.busy ? 'true' : undefined"
      @click="act"
    >
      {{ props.action }}
    </button>
  </div>
</template>

<style scoped>
/* 44 high at least, the attention row radius (10, as a tile), the button 6 from the edge. */
.attention {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  min-width: 0;
  min-height: 44px;
  box-sizing: border-box;
  padding: 6px 6px 6px 12px;
  border-radius: var(--radius-card);
}
.attention.bare {
  padding-right: 12px;
}
.attention.warning {
  background: var(--warning-soft);
}
.attention.danger {
  background: var(--danger-soft);
}
.icon {
  flex-shrink: 0;
}
.warning .icon {
  color: var(--warning);
}
.danger .icon {
  color: var(--danger);
}
.text {
  flex: 1 1 220px;
  min-width: 0;
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--ink);
  overflow-wrap: anywhere;
}
/* The outlined row button: 32 high, the one button this row has. */
.act {
  flex-shrink: 0;
  height: 32px;
  box-sizing: border-box;
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  background: var(--paper);
  color: var(--ink);
  white-space: nowrap;
}
.act:hover:not([aria-disabled='true']) {
  background: color-mix(in srgb, var(--ink) 4.5%, var(--paper));
}
/* Busy: dimmed like the other aria-disabled buttons of the settings pages, and it does not press in. */
.act[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.act[aria-disabled='true']:active {
  transform: none;
}
</style>
