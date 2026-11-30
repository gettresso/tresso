<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter, type RouteLocationNormalized } from 'vue-router'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import type { SignatureUpdate, SyncedSignature } from '@tresso/core'
import { ApiError, errorMessage } from '@/api/errors'
import FieldLabel from '@/forms/FieldLabel.vue'
import { provideRequiredFields } from '@/forms/required'
import { signatureSchema, type SignatureValues } from '@/forms/signatures'
import { useMailStore } from '@/stores/mail'
import { useSignaturesStore } from '@/stores/signatures'
import AttentionRow from '@/components/AttentionRow.vue'
import MenuButton, { type MenuItem } from '@/components/MenuButton.vue'
import SignaturePreview from '@/components/SignaturePreview.vue'
import LogoLoader from '@/components/LogoLoader.vue'

const NEW = 'new'
const SAVED = 'Saved. Scripts and external styles were removed.'
const MORE_ITEMS: MenuItem[] = [{ id: 'delete', label: 'Delete signature', danger: true }]

provideRequiredFields(signatureSchema)

const store = useSignaturesStore()
const mail = useMailStore()

/** The signature being edited, or NEW for one that is not saved yet. */
const selectedId = ref<string | null>(null)
const saving = ref(false)
const message = ref<string | null>(null)
const error = ref<string | null>(null)
const confirmingRemoval = ref(false)

/** Where the user wanted to go while the draft had changes: the question "Discard your changes?" is open for it. */
type Leave = { kind: 'select'; id: string } | { kind: 'new' } | { kind: 'route'; to: RouteLocationNormalized }
const pendingLeave = ref<Leave | null>(null)
/** What had the focus when the question opened, for Keep editing. */
let focusBeforeQuestion: HTMLElement | null = null
/** Set once the user chose to discard, so the navigation they asked for passes the guard. */
let leaving = false
const router = useRouter()

const newButton = ref<HTMLButtonElement | null>(null)
const nameInput = ref<HTMLInputElement | null>(null)
const moreMenu = ref<InstanceType<typeof MenuButton> | null>(null)
const keepButton = ref<HTMLButtonElement | null>(null)
const keepEditingButton = ref<HTMLButtonElement | null>(null)
const listbox = ref<HTMLElement | null>(null)

const { defineField, handleSubmit, errors, values, meta: formMeta, resetForm, setErrors, setFieldValue } = useForm<SignatureValues>({
  validationSchema: toTypedSchema(signatureSchema),
  initialValues: { name: '', html: '', defaultFor: [] },
})
const [name] = defineField('name')
const [html] = defineField('html')
const draftDefaults = computed(() => values.defaultFor ?? [])

const selected = computed<SyncedSignature | null>(() => store.signatures.find((s) => s.id === selectedId.value) ?? null)
function saved(): SignatureValues {
  const signature = selected.value
  if (signature === null) {
    return { name: '', html: '', defaultFor: [] }
  }

  return { name: signature.name, html: signature.html, defaultFor: store.defaultFor(signature.id) }
}

function sameAccounts(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id))
}

const dirty = computed(() => formMeta.value.dirty)

/** With no signature at all there is nothing to save, so New signature is the page's one ink button. */
const newIsPrimary = computed(() => store.signatures.length === 0 && selectedId.value === null)
/**
 * Save signature waits for a change (the decision on Save buttons): aria-disabled while a saved signature has none and
 * while a save is in flight. A new signature's Save stays pressable, so an empty one says what it still needs.
 */
const saveUnavailable = computed(() => saving.value || (selectedId.value !== NEW && !dirty.value))
const discardTitle = computed(() =>
  selectedId.value === NEW ? 'Discard this new signature?' : `Discard your changes to ${selected.value?.name ?? 'this signature'}?`,
)
const moreLabel = computed(() => `More for ${selected.value?.name ?? 'this signature'}`)

const size = computed(() => {
  const bytes = new TextEncoder().encode(values.html ?? '').length

  return bytes === 1 ? '1 byte' : `${bytes} bytes`
})

const defaultForError = computed(() => Object.entries(errors.value).find(([path]) => path.startsWith('defaultFor'))?.[1] ?? null)

function reset(): void {
  const current = saved()
  resetForm({ values: { ...current, defaultFor: [...current.defaultFor] } })
  confirmingRemoval.value = false
  pendingLeave.value = null
}

function select(id: string | null): void {
  selectedId.value = id
  message.value = null
  error.value = null
  reset()
}

async function focusName(): Promise<void> {
  await nextTick()
  nameInput.value?.focus()
}

/** The More button of the open signature, or New signature when no signature is open any more. */
async function focusMore(): Promise<void> {
  await nextTick()
  const more = (moreMenu.value?.$el as HTMLElement | undefined)?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
  ;(more ?? newButton.value)?.focus()
}

/** Opens the question before changes are thrown away, with the focus on Keep editing. */
async function askDiscard(leave: Leave): Promise<void> {
  if (pendingLeave.value === null) {
    focusBeforeQuestion = document.activeElement instanceof HTMLElement ? document.activeElement : null
  }
  confirmingRemoval.value = false
  pendingLeave.value = leave
  await nextTick()
  keepEditingButton.value?.focus()
}

async function open(leave: Leave): Promise<void> {
  if (leave.kind === 'route') {
    leaving = true
    try {
      await router.push(leave.to.fullPath)
    } finally {
      leaving = false
    }
    return
  }
  if (leave.kind === 'new') {
    select(NEW)
    await focusName()
    return
  }
  select(leave.id)
  await nextTick()
  listbox.value?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus()
}

/** Picking another signature, New signature or leaving the page asks first while the draft has changes. */
function go(leave: Leave): void {
  if (leave.kind === 'select' && leave.id === selectedId.value) {
    return
  }
  if (dirty.value) {
    void askDiscard(leave)
    return
  }
  void open(leave)
}

function discardAndGo(): void {
  const leave = pendingLeave.value
  if (leave !== null) {
    void open(leave)
  }
}

function keepEditing(): void {
  pendingLeave.value = null
  const back = focusBeforeQuestion
  focusBeforeQuestion = null
  void nextTick(() => (back?.isConnected ? back : nameInput.value)?.focus())
}

function startNew(): void {
  go({ kind: 'new' })
}

// Leaving the page inside the app asks the same question in the page; the navigation waits for its answer.
onBeforeRouteLeave((to) => {
  if (leaving || !dirty.value) {
    return true
  }
  void askDiscard({ kind: 'route', to })
  return false
})

/** Discard changes goes away with the changes: the focus moves to the name, the first field of the editor. */
function discard(): void {
  reset()
  void focusName()
}

// Opens the first signature once the synced copy has them, and follows changes from other devices while the draft
// has no changes of its own. A signature deleted elsewhere closes.
watch(
  () => [store.signatures, store.accounts] as const,
  () => {
    if (selectedId.value === null) {
      if (store.signatures.length > 0) {
        select(store.signatures[0]!.id)
      }
      return
    }
    if (selectedId.value !== NEW && selected.value === null) {
      select(store.signatures[0]?.id ?? null)
      return
    }
    if (selectedId.value !== NEW && !saving.value && !dirty.value) {
      reset()
    }
  },
  { immediate: true },
)

function meta(signature: SyncedSignature): string {
  const count = store.defaultFor(signature.id).length
  if (count === 0) {
    return 'Not a default'
  }

  return count === 1 ? 'Default for 1 account' : `Default for ${count} accounts`
}

/** For an account left unticked: what it inserts after saving, so ticking it shows what it replaces. */
function currentDefault(accountId: string): string | null {
  if (draftDefaults.value.includes(accountId)) {
    return null
  }
  const current = store.accounts.find((a) => a.id === accountId)?.defaultSignatureId ?? null
  const other = current === selectedId.value ? undefined : store.signatures.find((s) => s.id === current)

  return other?.name ?? 'no signature'
}

function toggleDefault(accountId: string): void {
  const ids = draftDefaults.value
  setFieldValue('defaultFor', ids.includes(accountId) ? ids.filter((id) => id !== accountId) : [...ids, accountId])
}

function changes(current: SignatureValues): SignatureUpdate {
  const original = saved()
  const changed: SignatureUpdate = {}
  if (current.name !== original.name) changed.name = current.name
  if (current.html !== original.html) changed.html = current.html
  if (!sameAccounts(current.defaultFor, original.defaultFor)) changed.defaultFor = current.defaultFor

  return changed
}

/**
 * The one red line a failed save or delete leaves: what the server said when it answered, and otherwise (no answer
 * at all) to check the connection, never "Failed to fetch".
 */
function failure(e: unknown, deleting: boolean): string {
  const lead = deleting ? 'The signature was not deleted.' : 'The signature was not saved.'
  // ApiError falls back to "Request to <path> failed (<status>)." when the body had no detail: that is no text to show.
  if (e instanceof ApiError && !/^Request to \S+ failed \(\d+\)\.$/.test(e.message)) {
    return `${lead} ${errorMessage(e)}`
  }

  return deleting ? `${lead} Check your connection and try again.` : `${lead} Check your connection and save again.`
}

async function run(action: () => Promise<void>, done: string, deleting = false): Promise<boolean> {
  saving.value = true
  error.value = null
  message.value = null
  try {
    await action()
    message.value = done
    return true
  } catch (e) {
    error.value = failure(e, deleting)
    if (e instanceof ApiError) setErrors(e.violations)
    return false
  } finally {
    saving.value = false
  }
}

const save = handleSubmit((current) => {
  if (selectedId.value === NEW) {
    return run(async () => {
      const created = await store.create({ name: current.name, html: current.html, defaultFor: current.defaultFor })
      selectedId.value = created.id
      reset()
    }, SAVED)
  }

  const id = selectedId.value
  const changed = changes(current)
  // Still reachable: the form counts the default accounts ticked off and on again (another order) as a change.
  if (id === null || Object.keys(changed).length === 0) {
    error.value = null
    message.value = 'Nothing changed.'
    return
  }

  return run(async () => {
    await store.update(id, changed)
    reset()
  }, SAVED)
})

/**
 * Save signature is never `disabled`, so the focus stays on it through a save; while it is aria-disabled a press (or
 * the shortcut) does nothing and announces nothing.
 */
function submit(): void {
  if (selectedId.value !== null && !saveUnavailable.value) {
    void save()
  }
}

async function askRemoval(): Promise<void> {
  confirmingRemoval.value = true
  await nextTick()
  keepButton.value?.focus()
}

function keep(): void {
  confirmingRemoval.value = false
  void focusMore()
}

function chooseMore(item: string): void {
  if (item === 'delete') {
    void askRemoval()
  }
}

async function remove(): Promise<void> {
  const id = selectedId.value
  if (id === null || id === NEW || saving.value) {
    return
  }

  const done = await run(
    async () => {
      await store.remove(id)
      select(store.signatures.find((s) => s.id !== id)?.id ?? null)
    },
    'Signature deleted.',
    true,
  )
  // The question closed with the signature: the focus goes to the next one's More button, or to New signature.
  if (done) {
    await focusMore()
  }
}

/** Cmd or Ctrl S anywhere on the page while a signature is open, the header's buttons included. */
function saveShortcut(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && selectedId.value !== null) {
    event.preventDefault()
    submit()
  }
}
</script>

<template>
  <section class="signatures" @keydown="saveShortcut">
    <header class="header">
      <div class="heading">
        <h2>Signatures</h2>
        <p>Signatures in HTML, the same on every device.</p>
      </div>
      <span class="status" role="status">{{ message }}</span>
      <button v-if="selectedId !== null && dirty" type="button" class="button button-quiet quiet" :disabled="saving" @click="discard">Discard changes</button>
      <button
        ref="newButton"
        type="button"
        class="button new"
        :class="newIsPrimary ? 'button-primary' : 'button-quiet quiet'"
        :disabled="saving"
        @click="startNew"
      >
        New signature
      </button>
      <button
        v-if="selectedId !== null"
        type="submit"
        form="signature-form"
        class="button button-primary save"
        :aria-disabled="saveUnavailable ? 'true' : undefined"
        aria-keyshortcuts="Meta+S Control+S"
      >
        Save signature
      </button>
    </header>

    <p v-if="!mail.ready" class="state" role="status"><LogoLoader /> Loading signatures…</p>
    <div v-else-if="store.signatures.length === 0 && selectedId !== NEW" class="empty">
      <span class="empty-title">No signatures yet</span>
      <span class="empty-line">Create one to add it to new messages automatically.</span>
    </div>

    <AttentionRow v-if="error" tone="danger" :text="error" />

    <div v-if="mail.ready && (store.signatures.length > 0 || selectedId === NEW)" class="layout">
      <div ref="listbox" role="listbox" aria-label="Signatures" class="list">
        <button
          v-for="signature in store.signatures"
          :key="signature.id"
          type="button"
          role="option"
          class="option"
          :aria-selected="signature.id === selectedId"
          @click="go({ kind: 'select', id: signature.id })"
        >
          <span class="option-name" dir="auto">{{ signature.name }}</span>
          <span class="option-meta">{{ meta(signature) }}</span>
        </button>
        <button v-if="selectedId === NEW" type="button" role="option" class="option" aria-selected="true">
          <span class="option-name" dir="auto">{{ (name ?? '').trim() || 'New signature' }}</span>
          <span class="option-meta">Not saved yet</span>
        </button>
      </div>

      <form v-if="selectedId !== null" id="signature-form" class="editor" aria-label="Signature editor" novalidate @submit.prevent="submit">
        <div class="name-row">
          <label class="field">
            <FieldLabel name="name">Name</FieldLabel>
            <input
              ref="nameInput"
              v-model="name"
              maxlength="120"
              dir="auto"
              :aria-invalid="errors.name ? 'true' : undefined"
              :aria-describedby="errors.name ? 'signature-name-error' : undefined"
            />
          </label>
          <MenuButton
            v-if="selectedId !== NEW"
            ref="moreMenu"
            variant="more"
            class="more"
            :label="moreLabel"
            :menu-label="moreLabel"
            :items="MORE_ITEMS"
            :disabled="saving"
            @choose="chooseMore"
          />
        </div>
        <small v-if="errors.name" id="signature-name-error" class="error" role="alert">{{ errors.name }}</small>

        <div v-if="confirmingRemoval" class="confirm" role="alertdialog" aria-labelledby="signature-delete-title" aria-describedby="signature-delete-text">
          <span class="confirm-text">
            <span id="signature-delete-title" class="confirm-title" dir="auto">Delete {{ selected?.name }}?</span>
            <span id="signature-delete-text" class="confirm-line">It disappears on every device, and accounts that use it get no signature.</span>
          </span>
          <button type="button" class="button delete" @click="remove">Delete signature</button>
          <button ref="keepButton" type="button" class="button button-quiet keep" @click="keep">Keep it</button>
        </div>

        <div v-if="pendingLeave" class="confirm" role="alertdialog" aria-labelledby="signature-discard-title" aria-describedby="signature-discard-text">
          <span class="confirm-text">
            <span id="signature-discard-title" class="confirm-title" dir="auto">{{ discardTitle }}</span>
            <span id="signature-discard-text" class="confirm-line">They were not saved.</span>
          </span>
          <button type="button" class="button delete discard" @click="discardAndGo">Discard changes</button>
          <button ref="keepEditingButton" type="button" class="button button-quiet keep" @click="keepEditing">Keep editing</button>
        </div>

        <div class="code">
          <div class="code-bar">
            <span class="code-note">Inline styles only. Scripts and external CSS are removed on save.</span>
            <span class="size">{{ size }}</span>
          </div>
          <label for="signature-html" class="visually-hidden">Signature HTML</label>
          <textarea
            id="signature-html"
            v-model="html"
            spellcheck="false"
            rows="8"
            :aria-invalid="errors.html ? 'true' : undefined"
            :aria-describedby="errors.html ? 'signature-html-error' : undefined"
          />
        </div>
        <small v-if="errors.html" id="signature-html-error" class="error">{{ errors.html }}</small>

        <div class="previews">
          <span class="label">Live preview</span>
          <div class="preview-grid">
            <div class="preview light">
              <span class="preview-label">Light background</span>
              <SignaturePreview :html="html ?? ''" background="light" />
            </div>
            <div class="preview dark">
              <span class="preview-label">Dark background</span>
              <SignaturePreview :html="html ?? ''" background="dark" />
            </div>
          </div>
        </div>

        <fieldset class="defaults">
          <legend>Default for</legend>
          <p v-if="store.accounts.length === 0" class="hint">Add a mail account to use this signature by default.</p>
          <div v-else class="checks">
            <label v-for="account in store.accounts" :key="account.id" class="check">
              <input type="checkbox" :checked="draftDefaults.includes(account.id)" @change="toggleDefault(account.id)" />
              <span dir="auto">{{ account.displayName }}</span>
              <span v-if="currentDefault(account.id)" class="now">(now {{ currentDefault(account.id) }})</span>
            </label>
          </div>
          <small v-if="defaultForError" class="error">{{ defaultForError }}</small>
        </fieldset>
      </form>
    </div>
  </section>
</template>

<style scoped>
.signatures {
  display: flex;
  flex-direction: column;
  gap: 16px;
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
.state,
.empty-line,
.hint {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-2);
}
/* The result of the last save or delete: quiet meta beside the actions, never a pill. */
.status {
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-2);
}
.header .button {
  flex-shrink: 0;
}
/* The quiet actions of the head, in the ink as the board draws them. */
.quiet {
  padding: 0 12px;
  color: var(--ink);
}
/* Save signature waits for a change, and for a save in flight: dimmed, and a press does nothing. */
.save[aria-disabled='true'] {
  opacity: 0.55;
  cursor: default;
}
.save[aria-disabled='true']:hover {
  background: var(--ink);
}
.save[aria-disabled='true']:active {
  transform: none;
}
.state {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 24px 4px;
  font-size: 14px;
  line-height: 20px;
}
/* A card: paper, a hairline edge drawn inside, radius 14 (the List row board). */
.empty,
.list,
.editor {
  border-radius: var(--radius-panel);
  background: var(--paper);
  box-shadow: inset 0 0 0 1px var(--line);
}
.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 40px 16px;
  text-align: center;
}
.empty-title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}
.layout {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 16px;
}
.list {
  display: flex;
  flex: 1 1 220px;
  flex-direction: column;
  gap: 2px;
  box-sizing: border-box;
  max-width: 220px;
  padding: 6px;
}
.option {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--radius-row);
  background: transparent;
  color: var(--ink);
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.option:hover {
  background: var(--ground);
}
/* The selected signature: the quiet pill, a flat tint with no edge (the Selection board). */
.option[aria-selected='true'] {
  background: var(--pill-quiet);
}
.option:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.option-name {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.option-meta {
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-2);
}
.editor {
  display: flex;
  flex: 999 1 420px;
  flex-direction: column;
  gap: 14px;
  box-sizing: border-box;
  min-width: 0;
  padding: 16px;
}
.name-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}
.name-row .field {
  flex: 1;
}
/* The row's More button stands as high as the name field beside it. */
.more {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  height: 36px;
}
.error {
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--danger);
}
.confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--radius-card);
  box-shadow: inset 0 0 0 1px var(--line-strong);
}
.confirm-text {
  display: flex;
  flex: 1 1 260px;
  flex-direction: column;
  min-width: 0;
}
.confirm-title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.confirm-line {
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-2);
}
/* The outlined red button of the question, 32 high, and the quiet Keep it beside it. */
.confirm .button {
  height: 32px;
}
.delete {
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  background: var(--paper);
  color: var(--danger);
}
.delete:hover {
  background: color-mix(in srgb, var(--ink) 4.5%, var(--paper));
}
.keep {
  padding: 0 10px;
}
.code {
  overflow: hidden;
  border-radius: var(--radius-card);
  box-shadow: inset 0 0 0 1px var(--line-strong);
}
.code:focus-within {
  box-shadow: inset 0 0 0 1px var(--focus);
}
.code-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--tile);
  color: var(--ink-2);
  font-size: 13px;
  line-height: 19px;
}
.code-note {
  flex: 1;
  min-width: 0;
}
.size {
  font: 400 12px/16px var(--font-mono);
}
textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-height: 156px;
  margin: 0;
  padding: 10px 12px;
  border: 0;
  outline: 0;
  resize: vertical;
  background: var(--paper);
  color: var(--ink);
  font: 400 13px/19px var(--font-mono);
  white-space: pre;
}
.previews {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.label,
legend {
  font-size: 13px;
  line-height: 19px;
  font-weight: 600;
}
.preview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 12px;
}
/* The frames stand for a message on white and on a dark mail app, whatever the theme of Tresso itself. */
.preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border-radius: var(--radius-card);
}
.preview.light {
  background: #fff;
  box-shadow: inset 0 0 0 1px #e3e5e9;
}
.preview.dark {
  background: #1b1d22;
  box-shadow: inset 0 0 0 1px #2a2f38;
}
.preview-label {
  font-size: 12px;
  line-height: 16px;
  font-weight: 600;
}
.light .preview-label {
  color: #4a505c;
}
.dark .preview-label {
  color: #b5bbc6;
}
.defaults {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.defaults legend {
  padding: 0 0 4px;
}
.checks {
  display: flex;
  flex-wrap: wrap;
  gap: 0 24px;
}
.check {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  font-size: 14px;
  cursor: pointer;
}
.check input {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: var(--ink);
}
.now {
  color: var(--ink-2);
}
@media (max-width: 760px) {
  .list {
    max-width: none;
  }
}
</style>
