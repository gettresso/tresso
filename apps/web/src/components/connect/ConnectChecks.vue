<script setup lang="ts">
import { ref, watch } from 'vue'

/**
 * A short list of things being done in order (the rows of the detecting and checking states of the ConnectFlow
 * board): one mark per line, ticked when done, a small spinner on the one running, a dot on the ones waiting.
 *
 * The step's heading says what is going on and is read when it takes focus, so nothing is said when the list appears.
 * After that, each line that starts running is announced once, politely. A check that fails takes the user back to
 * the step it came from, which says what failed, so the list itself has no failed line.
 */
const props = defineProps<{ labels: string[]; stage: number }>()

const progress = ref('')
watch(
  () => props.stage,
  (stage) => {
    progress.value = stage < props.labels.length ? (props.labels[stage] ?? '') : ''
  },
)

function state(index: number): 'done' | 'running' | 'pending' {
  return index < props.stage ? 'done' : index === props.stage ? 'running' : 'pending'
}
const SAID: Record<ReturnType<typeof state>, string> = { done: 'done', running: 'in progress', pending: 'waiting' }
</script>

<template>
  <ol class="checks">
    <li v-for="(label, index) in labels" :key="label" :class="state(index)">
      <span class="mark" aria-hidden="true">
        <svg v-if="state(index) === 'done'" class="tick" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
        <svg v-else-if="state(index) === 'running'" class="spin" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
          <circle cx="12" cy="12" r="9" stroke-opacity="0.16" />
          <path d="M12 3a9 9 0 019 9" />
        </svg>
        <span v-else class="dot" />
      </span>
      <span class="label">{{ label }}</span>
      <span class="visually-hidden">({{ SAID[state(index)] }})</span>
    </li>
  </ol>
  <p class="visually-hidden" role="status">{{ progress }}</p>
</template>

<style scoped>
/* Calm lines, no card: a mark and a sentence, as the board draws them. */
.checks {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}
li {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--ink);
  font-size: 15px;
  line-height: 22px;
}
li.pending {
  color: var(--ink-2);
}
.mark {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
}
.tick {
  color: var(--know);
}
.spin {
  animation: checks-spin 0.9s linear infinite;
}
.dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--line-strong);
}
.label {
  min-width: 0;
  overflow-wrap: anywhere;
}
@keyframes checks-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .spin {
    animation: none;
  }
}
</style>
