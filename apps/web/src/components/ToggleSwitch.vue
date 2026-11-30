<script setup lang="ts">
import { watch } from 'vue'

/**
 * The one on/off switch of the settings pages and the dialogs (the switch on the SettingsNotifications and SettingsBrief
 * boards): a real button with role="switch" and aria-checked, bound with v-model. Space and Enter toggle it through the
 * button's own click, so a key press never toggles twice.
 *
 * It always has a name: `label` when the row shows no text that names it, or `labelledby`, the id of the row's visible
 * title, so speech input and screen readers find it by what the row says. `describedby` points at the row's help line.
 *
 * `disabled` makes it a disabled button: it leaves the tab order, reads as dimmed and does nothing. `locked` keeps it in
 * the tab order and readable but refuses the change (aria-disabled), for a switch whose row explains why it cannot move,
 * as on the Assistants page and the switched-off brief; pass the id of that reason in `describedby`. Both look the same,
 * dimmed as every control that is unavailable, so a locked switch does not look as if it would move. Other attributes
 * (an id, aria-invalid) land on the button.
 */
type Naming = { label: string; labelledby?: undefined } | { label?: undefined; labelledby: string }

const props = withDefaults(defineProps<{ modelValue: boolean; disabled?: boolean; locked?: boolean; describedby?: string } & Naming>(), {
  disabled: false,
  locked: false,
  describedby: undefined,
  label: undefined,
  labelledby: undefined,
})
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()

if (import.meta.env.DEV) {
  watch(
    () => [props.label, props.labelledby],
    ([label, labelledby]) => {
      if (!label && !labelledby) {
        console.warn('ToggleSwitch needs a name: pass `label` or `labelledby`.')
      }
    },
    { immediate: true },
  )
}

function toggle(): void {
  if (props.disabled || props.locked) return
  emit('update:modelValue', !props.modelValue)
}
</script>

<template>
  <button
    type="button"
    role="switch"
    class="toggle-switch"
    :aria-checked="props.modelValue ? 'true' : 'false'"
    :aria-label="props.labelledby ? undefined : props.label"
    :aria-labelledby="props.labelledby"
    :aria-describedby="props.describedby"
    :aria-disabled="props.locked && !props.disabled ? 'true' : undefined"
    :disabled="props.disabled"
    @click="toggle"
  >
    <span class="knob" aria-hidden="true" />
  </button>
</template>

<style scoped>
/*
 * Drawn 40 by 24 with a 20 knob 2 from the edge. The ::before reaches 10 above and below and 2 to each side, so the
 * target is 44 by 44 without changing the drawing; a list row (14 above and below its 36 content) has room for it.
 * The global focus ring stays on the button's own outline, so nothing here clips it.
 */
.toggle-switch {
  position: relative;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 40px;
  height: 24px;
  padding: 2px;
  border: 0;
  border-radius: 999px;
  background: var(--line-strong);
  cursor: pointer;
  transition: background-color var(--motion-fast) ease;
}
.toggle-switch::before {
  content: '';
  position: absolute;
  inset: -10px -2px;
}
.toggle-switch[aria-checked='true'] {
  background: var(--ink);
}
/* Unavailable, disabled or locked: dimmed to the value of every unavailable control (the boards' 0.4 for Save). */
.toggle-switch:disabled,
.toggle-switch[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.knob {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  /* The board draws the knob of a switch that is off white in light. */
  background: #ffffff;
  box-shadow: var(--switch-knob-shadow);
  transition:
    transform var(--motion-fast) var(--ease-out),
    background-color var(--motion-fast) ease;
}
.toggle-switch[aria-checked='true'] .knob {
  transform: translateX(16px);
  background: var(--paper);
}

@media (prefers-color-scheme: dark) {
  .knob {
    background: var(--ink);
  }
}

/* Movement is left out when asked; the colour fade stays, so the change still reads as a change. */
@media (prefers-reduced-motion: reduce) {
  .knob {
    transition: background-color var(--motion-fast) ease;
  }
}
</style>
