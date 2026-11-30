<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import type { SignatureUpdate, SyncedSignature } from '@tresso/core'
import { ApiError, serverSaid } from '@/api/errors'
import FieldLabel from '@/forms/FieldLabel.vue'
import { provideRequiredFields } from '@/forms/required'
import { signatureSchema, type SignatureValues } from '@/forms/signatures'
import { useMailStore } from '@/stores/mail'
import { useSignaturesStore } from '@/stores/signatures'
import AttentionRow from '@/components/AttentionRow.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'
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
/**
 * A save of the open signature is on its way. Nothing in the editor changes meanwhile: a successful save fills it with
 * what the server stored, so an edit made during it would be lost. The name and the HTML are read only, the default
 * accounts ignore a tick, and each of them says why (SAVING_ID).
 */
const saving = ref(false)
/** A delete of the open signature is on its way. */
const deleting = ref(false)
/** A save or a delete is on its way: the actions that would start another one wait for it. */
const busy = computed(() => saving.value || deleting.value)
/** The hidden sentence every locked control of the editor adds to its description while a save runs. */
const SAVING_ID = 'signature-saving'
const message = ref<string | null>(null)
const error = ref<string | null>(null)
const confirmingRemoval = ref(false)

const newButton = ref<HTMLButtonElement | null>(null)
const discardButton = ref<HTMLButtonElement | null>(null)
const saveButton = ref<HTMLButtonElement | null>(null)
/** A signature picked in the list while a delete ran: it opens once the delete succeeded, and is dropped otherwise. */
let heldPick: string | null = null
const nameInput = ref<HTMLInputElement | null>(null)
const moreMenu = ref<InstanceType<typeof MenuButton> | null>(null)
const keepButton = ref<HTMLButtonElement | null>(null)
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
const saveUnavailable = computed(() => busy.value || (selectedId.value !== NEW && !dirty.value))

/** A control's description: its own ids, and while a save runs why it does not change. */
function describedWhileSaving(...ids: (string | null | undefined)[]): string | undefined {
  const all = [...ids.filter((id): id is string => typeof id === 'string' && id !== ''), ...(saving.value ? [SAVING_ID] : [])]
  return all.length > 0 ? all.join(' ') : undefined
}

/** Saves that succeeded on this page: a switch that waited for one keeps its result announced. */
let savesDone = 0
/** While a delete runs: its outcome, which leaving the page waits for (true once it deleted). */
let deleteOutcome: Promise<boolean> | null = null
// Registered before the guard: a leave during a delete waits for it, goes once the signature is deleted, and is dropped
// when the delete failed, so the failure is shown on the page.
onBeforeRouteLeave(() => deleteOutcome ?? true)

// Picking another signature, New signature and leaving the page inside the app ask first while the draft has changes.
// While a save is on its way they wait for it: they go ahead once the draft is saved, and ask if the save failed.
const {
  asking,
  question,
  confirmLeave,
  discard: discardAndGo,
  keep: keepEditing,
} = useDiscardGuard({
  dirty,
  saving,
  name: () => selected.value?.name,
  title: () => (selectedId.value === NEW ? 'Discard this new signature?' : null),
})
const moreLabel = computed(() => `More for ${selected.value?.name ?? 'this signature'}`)

const size = computed(() => {
  const bytes = new TextEncoder().encode(values.html ?? '').length

  return bytes === 1 ? '1 byte' : `${bytes} bytes`
})

const defaultForError = computed(() => Object.entries(errors.value).find(([path]) => path.startsWith('defaultFor'))?.[1] ?? null)

/** Fills the form with the saved signature, without touching an open question. */
function refill(): void {
  const current = saved()
  resetForm({ values: { ...current, defaultFor: [...current.defaultFor] } })
}

function reset(): void {
  refill()
  confirmingRemoval.value = false
}

/** Opens a signature. `keepResult` keeps the result of a save that the switch waited for, so it is still announced. */
function select(id: string | null, keepResult = false): void {
  selectedId.value = id
  if (!keepResult) {
    message.value = null
  }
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

async function focusSelectedOption(): Promise<void> {
  await nextTick()
  listbox.value?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus()
}

/**
 * Opens another signature, once changes to this one are discarded or there are none. While a save runs it waits for
 * the save (through the guard) and keeps its result announced; while a delete runs the pick waits for the delete.
 */
async function pick(id: string): Promise<void> {
  if (id === selectedId.value) {
    return
  }
  if (deleting.value) {
    heldPick = id
    return
  }
  const saves = savesDone
  if (!(await confirmLeave())) {
    return
  }
  // A save that ended while the switch waited (during it, or pressed instead of answering the question) stays said.
  select(id, savesDone > saves)
  await focusSelectedOption()
}

/** New signature is aria-disabled while a save or a delete runs: a press then does nothing. */
async function startNew(): Promise<void> {
  const saves = savesDone
  if (busy.value || !(await confirmLeave())) {
    return
  }
  select(NEW, savesDone > saves)
  await focusName()
}

/**
 * Discard changes goes away with the changes: the focus moves to the name, the first field of the editor. It is
 * aria-disabled while a save or a delete runs, and a press then does nothing.
 */
function discard(): void {
  if (busy.value) {
    return
  }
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
    // A delete on its way decides which signature opens next once it is done (the next one, or one picked meanwhile).
    if (deleting.value) {
      return
    }
    if (selectedId.value !== NEW && selected.value === null) {
      // Deleted on another device: an open question about its changes closes, and nothing goes ahead on it.
      keepEditing()
      select(store.signatures[0]?.id ?? null)
      return
    }
    // A newer copy of the open signature (a sync): the form follows it while it holds no changes of its own, without
    // closing an open question.
    if (selectedId.value !== NEW && !saving.value && !dirty.value) {
      refill()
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

/**
 * Ticks or unticks one account, keeping the accounts' own order (the order the saved list has): unticking and
 * ticking again leaves the form as it was, so it does not count as a change. While a save runs the box shows the
 * draft's choice again.
 */
function toggleDefault(accountId: string, event: Event): void {
  const ids = draftDefaults.value
  if (saving.value) {
    ;(event.target as HTMLInputElement).checked = ids.includes(accountId)
    return
  }
  setFieldValue(
    'defaultFor',
    store.accounts.map((a) => a.id).filter((id) => (id === accountId ? !ids.includes(id) : ids.includes(id))),
  )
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
 * The one red line a failed save or delete leaves: the server's own words when it gave a reason, and otherwise (no
 * answer, or an answer without a reason) to check the connection, never "Failed to fetch" or a request line.
 */
function failure(e: unknown, deleting: boolean): string {
  const lead = deleting ? 'The signature was not deleted.' : 'The signature was not saved.'
  const said = serverSaid(e)
  if (said !== null) {
    return `${lead} ${said}`
  }

  return deleting ? `${lead} Check your connection and try again.` : `${lead} Check your connection and save again.`
}

async function run(action: () => Promise<void>, done: string, removal = false): Promise<boolean> {
  const flag = removal ? deleting : saving
  flag.value = true
  error.value = null
  message.value = null
  try {
    await action()
    message.value = done
    return true
  } catch (e) {
    error.value = failure(e, removal)
    if (e instanceof ApiError) setErrors(e.violations)
    return false
  } finally {
    flag.value = false
  }
}

const save = handleSubmit((current) => {
  if (selectedId.value === NEW) {
    return run(async () => {
      const created = await store.create({ name: current.name, html: current.html, defaultFor: current.defaultFor })
      selectedId.value = created.id
      savesDone += 1
      reset()
    }, SAVED)
  }

  const id = selectedId.value
  // Save is pressable for a saved signature only while the form differs from it, so there is always a change here.
  if (id === null) {
    return
  }
  const changed = changes(current)

  return run(async () => {
    await store.update(id, changed)
    savesDone += 1
    reset()
  }, SAVED)
})

/**
 * Save signature is never `disabled`, so the focus stays on it through a save; while it is aria-disabled a press (or
 * the shortcut) does nothing and announces nothing.
 */
function submit(): void {
  if (selectedId.value === null || saveUnavailable.value) {
    return
  }
  const fromDiscard = discardButton.value !== null && document.activeElement === discardButton.value
  void save().then(async () => {
    // Saved from Discard changes (with the shortcut): that button went with the changes, so the focus goes to Save.
    await nextTick()
    if (fromDiscard && (document.activeElement === null || document.activeElement === document.body)) {
      saveButton.value?.focus()
    }
  })
}

// One question at a time, the other way round too: asking about changes closes an open Delete question.
watch(asking, (open) => {
  if (open) {
    confirmingRemoval.value = false
  }
})

async function askRemoval(): Promise<void> {
  // One question at a time: an open "Discard your changes?" closes, and what waited on it does not happen.
  keepEditing()
  confirmingRemoval.value = true
  await nextTick()
  keepButton.value?.focus()
}

function keep(): void {
  confirmingRemoval.value = false
  void focusMore()
}

function chooseMore(item: string): void {
  if (item === 'delete' && !busy.value) {
    void askRemoval()
  }
}

async function remove(): Promise<void> {
  const id = selectedId.value
  if (id === null || id === NEW || busy.value) {
    return
  }

  let picked = false
  let decide!: (deleted: boolean) => void
  deleteOutcome = new Promise<boolean>((resolve) => {
    decide = resolve
  })
  const done = await run(
    async () => {
      await store.remove(id)
      // A signature picked meanwhile opens instead of the next one.
      const asked = heldPick
      picked = asked !== null && asked !== id && store.signatures.some((s) => s.id === asked)
      select(picked ? asked : (store.signatures.find((s) => s.id !== id)?.id ?? null))
    },
    'Signature deleted.',
    true,
  )
  // A pick or a leave made during a delete that failed is dropped: the signature stays open with its question.
  heldPick = null
  deleteOutcome = null
  decide(done)
  // The question closed with the signature: the focus goes to the picked signature, else the next one's More button,
  // or to New signature.
  if (done) {
    await (picked ? focusSelectedOption() : focusMore())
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
      <button
        v-if="selectedId !== null && dirty"
        ref="discardButton"
        type="button"
        class="button button-quiet quiet"
        :aria-disabled="busy ? 'true' : undefined"
        @click="discard"
      >
        Discard changes
      </button>
      <button
        ref="newButton"
        type="button"
        class="button new"
        :class="newIsPrimary ? 'button-primary' : 'button-quiet quiet'"
        :aria-disabled="busy ? 'true' : undefined"
        @click="startNew"
      >
        New signature
      </button>
      <button
        v-if="selectedId !== null"
        ref="saveButton"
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
          @click="pick(signature.id)"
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
              :readonly="saving"
              :aria-invalid="errors.name ? 'true' : undefined"
              :aria-describedby="describedWhileSaving(errors.name ? 'signature-name-error' : null)"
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
            :locked="busy"
            :describedby="saving ? SAVING_ID : undefined"
            @choose="chooseMore"
          />
        </div>
        <small v-if="errors.name" id="signature-name-error" class="error" role="alert">{{ errors.name }}</small>
        <!-- Why the editor does not change while a save runs: read with each of its controls. -->
        <span :id="SAVING_ID" hidden>Your changes are being saved.</span>

        <div v-if="confirmingRemoval" class="confirm" role="alertdialog" aria-labelledby="signature-delete-title" aria-describedby="signature-delete-text">
          <p id="signature-delete-title">
            <strong>Delete <span dir="auto">{{ selected?.name }}</span>?</strong>
          </p>
          <p id="signature-delete-text">It disappears on every device, and accounts that use it get no signature.</p>
          <div class="confirm-actions">
            <button type="button" class="button button-danger" @click="remove">Delete signature</button>
            <button ref="keepButton" type="button" class="button button-quiet" @click="keep">Keep it</button>
          </div>
        </div>

        <DiscardQuestion v-if="asking" v-bind="question" @discard="discardAndGo" @keep="keepEditing" />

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
            :readonly="saving"
            :aria-invalid="errors.html ? 'true' : undefined"
            :aria-describedby="describedWhileSaving(errors.html ? 'signature-html-error' : null)"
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
          <div v-else class="checks" :class="{ locked: saving }">
            <label v-for="account in store.accounts" :key="account.id" class="check">
              <input
                type="checkbox"
                :checked="draftDefaults.includes(account.id)"
                :aria-disabled="saving ? 'true' : undefined"
                :aria-describedby="describedWhileSaving()"
                @change="toggleDefault(account.id, $event)"
              />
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
  opacity: 0.4;
  cursor: default;
}
/* Discard changes and New signature while a save or a delete runs: dimmed as More and Save, and a press does nothing. */
.header .button[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.new.button-primary[aria-disabled='true']:hover {
  background: var(--ink);
}
.quiet[aria-disabled='true']:hover {
  background: transparent;
}
.header .button[aria-disabled='true']:active {
  transform: none;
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
  padding: 14px;
  border: 1px solid var(--danger);
  border-radius: var(--radius-card);
  font-size: 14px;
  line-height: 20px;
}
.confirm p {
  margin: 0 0 8px;
  overflow-wrap: anywhere;
}
.confirm-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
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
/* Locked while a save runs, dimmed as every control that is unavailable (Save, the settings pages' fields). */
.field input[readonly],
textarea[readonly],
.checks.locked {
  opacity: 0.4;
  cursor: default;
}
.checks.locked .check {
  cursor: default;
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
