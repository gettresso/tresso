<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onScopeDispose, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, RouterLink, useRoute, useRouter, type RouteLocationNormalized, type RouteLocationRaw } from 'vue-router'
import { useForm } from 'vee-validate'
import { toTypedSchema } from '@vee-validate/zod'
import { VERDICTS, verdictLabel, type SmartInboxUpdate, type SyncedSmartInbox, type Verdict } from '@tresso/core'
import { ApiError, serverSaid } from '@/api/errors'
import FieldLabel from '@/forms/FieldLabel.vue'
import { provideRequiredFields } from '@/forms/required'
import { SMART_INBOX_INSTRUCTIONS_MAX, SMART_INBOX_NAME_MAX, smartInboxSchema, type SmartInboxValues } from '@/forms/smartInboxes'
import { useMailStore } from '@/stores/mail'
import { useBatchesStore } from '@/stores/batches'
import { useSmartInboxesStore } from '@/stores/smartInboxes'
import AppIcon from '@/components/AppIcon.vue'
import AttentionRow from '@/components/AttentionRow.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import ListRow from '@/components/ListRow.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import MenuButton, { type MenuItem } from '@/components/MenuButton.vue'
import SenderListField from '@/components/SenderListField.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useDiscardGuard } from '@/components/useDiscardGuard'

provideRequiredFields(smartInboxSchema)

const route = useRoute()
const router = useRouter()
const store = useSmartInboxesStore()
const mail = useMailStore()
const batches = useBatchesStore()

const LIST: RouteLocationRaw = { name: 'settings-smart-inboxes' }

const id = computed(() => (typeof route.params.smartInboxId === 'string' ? route.params.smartInboxId : 'new'))
const isNew = computed(() => id.value === 'new')
const existing = computed<SyncedSmartInbox | null>(() => store.smartInboxes.find((s) => s.id === id.value) ?? null)
/** Only a smart inbox the user made can be deleted; one that came with Tresso has no More menu. */
const deletable = computed(() => !isNew.value && existing.value !== null && !existing.value.builtin)
const loading = computed(() => !isNew.value && !mail.ready)

/**
 * A save of the form is on its way. Nothing in the form changes meanwhile: a successful save fills the form with what
 * the server stored, so an edit made during it would be lost. The fields are read only, the verdict and the sender
 * lists ignore input, the switches are locked, and each of them says why (SAVING_ID).
 */
const saving = ref(false)
/** A delete of the smart inbox is on its way; Save and Delete wait for it. */
const deleting = ref(false)
/** Set while this page deletes its smart inbox, so the synced copy losing it does not count as a delete elsewhere. */
let removing = false
/** The hidden sentence every locked control of the form adds to its description while a save runs. */
const SAVING_ID = 'smart-inbox-saving'
/** What the one red row says after a save or a delete failed for a reason no field shows; null when nothing failed. */
const failure = ref<string | null>(null)
const confirmingRemoval = ref(false)

const MENU: MenuItem[] = [{ id: 'delete', label: 'Delete smart inbox', danger: true }]

/** Save's keyboard shortcut, shown as the button's tooltip the way the board writes it. */
const SHORTCUT = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? { shown: 'Cmd S', keys: 'Meta+S' } : { shown: 'Ctrl S', keys: 'Control+S' }

const VERDICT_HELP: Record<Verdict, string> = {
  do: 'Matching mail is something for you to do.',
  delegate: 'Matching mail is meant for someone else to handle.',
  know: 'Matching mail is good to know and stays out of the way.',
  none: 'Only grouped here, no verdict is set.',
}

const { defineField, handleSubmit, errors, values, meta, resetForm, setErrors } = useForm<SmartInboxValues>({
  validationSchema: toTypedSchema(smartInboxSchema),
  initialValues: { name: '', instructions: '', includeSenders: [], excludeSenders: [], verdict: 'do', autoCreateTodo: false, batchDelivery: false },
})
const [name] = defineField('name')
const [instructions] = defineField('instructions')
const [includeSenders] = defineField('includeSenders')
const [excludeSenders] = defineField('excludeSenders')
const [verdict] = defineField('verdict')
const [autoCreateTodo] = defineField('autoCreateTodo')
const [batchDelivery] = defineField('batchDelivery')

// Todos come from mail to do: another verdict switches the setting off.
watch(verdict, (next) => {
  if (next !== 'do' && autoCreateTodo.value) {
    autoCreateTodo.value = false
  }
})

/**
 * Save waits for something to save: a change to a smart inbox, or a new one that could be saved as it stands. It stays
 * focusable while it waits (aria-disabled), so focus is not lost when a save turns it off, and it is off while a save
 * or a delete is under way.
 */
// A new one is checked against the schema here and now: the form's own validity follows a typed key only after its
// validation ran, and a quick Enter would otherwise find Save still off.
const canSave = computed(() => !saving.value && !deleting.value && !loading.value && (isNew.value ? smartInboxSchema.safeParse(values).success : meta.value.dirty))

/** A control's description: its own ids, and while a save runs why it does not change. */
function describedWhileSaving(...ids: (string | null | undefined)[]): string | undefined {
  const all = [...ids.filter((id): id is string => typeof id === 'string' && id !== ''), ...(saving.value ? [SAVING_ID] : [])]
  return all.length > 0 ? all.join(' ') : undefined
}

/**
 * The user's own navigation away from this page that has not ended yet (a link, the settings menu, Back or Forward in
 * the browser), held by the question about the changes, by a save or by a delete. When a save or a delete that it
 * waited for succeeds, that navigation goes ahead with its own kind (push, replace, Back) and the page does not go
 * back to the list by itself. It is forgotten once it ends, whether it arrived, was stopped, was replaced or failed
 * (a page that could not be loaded); `ended` settles then, so the page can still leave when it did not go.
 */
interface HeldLeave {
  to: RouteLocationNormalized
  ended: Promise<void>
  end: () => void
}
let heldLeave: HeldLeave | null = null
/** The page is gone (it left, or the app signed out): nothing waits on it any more. */
let unmounted = false
onBeforeUnmount(() => {
  unmounted = true
  // Nothing waits on a navigation of a page that is gone.
  heldLeave?.end()
})
/** Navigations this page starts itself (back to the list after a save or a delete): they are not the user's. */
let leavingOnPurpose = 0
/** While a delete runs: its outcome, which a leave asked for meanwhile waits for (true once it deleted). */
let deleteOutcome: Promise<boolean> | null = null

function holdLeave(to: RouteLocationNormalized): true | Promise<boolean> {
  if (leavingOnPurpose > 0) {
    return true
  }
  let end!: () => void
  const ended = new Promise<void>((resolve) => {
    end = resolve
  })
  // A newer navigation of the user's replaces an older one that is still held (it cancels it, or a guard redirected
  // it): whatever waits on the older one waits on the newer one now, and goes on when that one ends.
  const previous = heldLeave
  heldLeave = { to, ended, end }
  if (previous !== null) {
    void ended.then(previous.end)
  }
  // A delete on its way: the leave goes once the smart inbox is deleted, and is dropped when the delete failed.
  return deleteOutcome ?? true
}
// Registered before the guard, so they see a navigation before the guard holds it, and a delete holds it first.
onBeforeRouteLeave((to) => holdLeave(to))
onBeforeRouteUpdate((to, from) => (to.path === from.path ? true : holdLeave(to)))
function leaveEnded(to: RouteLocationNormalized): void {
  if (heldLeave !== null && heldLeave.to === to) {
    heldLeave.end()
    heldLeave = null
  }
}
// A navigation ends in afterEach, or in onError when it threw (vue-router skips afterEach then). The router prints a
// navigation error itself only while nobody listens for one, and no other part of the app does: so this handler prints
// it as the router would, and the error stays visible while this page is open.
onScopeDispose(router.afterEach((to) => leaveEnded(to)))
onScopeDispose(
  router.onError((error: unknown, to) => {
    leaveEnded(to)
    console.error(error)
  }),
)

/**
 * Once the user's navigation that a save or a delete let go has ended: when it did not take the page away from where
 * it was (it failed, or another guard stopped it), the page leaves this form for the list as it would have.
 */
async function leaveUnlessGone(held: HeldLeave, from: string, focusOn: string | null): Promise<void> {
  await held.ended
  if (!unmounted && router.currentRoute.value.fullPath === from) {
    await leave(focusOn)
  }
}

/**
 * Changes are never thrown away silently: leaving the page (Cancel, Back, the settings menu, any in-app navigation)
 * asks first while the form differs from what is saved, or a new smart inbox has something typed.
 */
const discardGuard = useDiscardGuard({
  dirty: () => !loading.value && meta.value.dirty,
  // While a save is on its way a leave waits for it: it goes ahead once the form is saved, and asks if the save failed.
  saving,
  name: () => existing.value?.name,
  title: () => (isNew.value ? 'Discard this new smart inbox?' : null),
})
const { asking, question } = discardGuard

// One question at a time: asking about the changes closes the delete question.
watch(asking, (open) => {
  if (open) {
    confirmingRemoval.value = false
  }
})

const nameInput = ref<HTMLInputElement | null>(null)
const instructionsInput = ref<HTMLTextAreaElement | null>(null)
const more = ref<InstanceType<typeof MenuButton> | null>(null)
const keepButton = ref<HTMLButtonElement | null>(null)
const includeField = ref<InstanceType<typeof SenderListField> | null>(null)
const excludeField = ref<InstanceType<typeof SenderListField> | null>(null)

onMounted(() => void batches.load())

function listError(path: 'includeSenders' | 'excludeSenders'): string | null {
  return Object.entries(errors.value).find(([field]) => field === path || field.startsWith(`${path}[`))?.[1] ?? null
}

function saved(): SmartInboxValues {
  const smartInbox = existing.value
  if (smartInbox === null) {
    return { name: '', instructions: '', includeSenders: [], excludeSenders: [], verdict: 'do', autoCreateTodo: false, batchDelivery: false }
  }

  return {
    name: smartInbox.name,
    instructions: smartInbox.instructions,
    includeSenders: [...smartInbox.includeSenders],
    excludeSenders: [...smartInbox.excludeSenders],
    verdict: smartInbox.verdict,
    autoCreateTodo: smartInbox.autoCreateTodo,
    batchDelivery: smartInbox.batchDelivery ?? false,
  }
}

function reset(): void {
  resetForm({ values: saved() })
  confirmingRemoval.value = false
}

// Fills the form once the synced copy has the smart inbox, and follows changes from other devices while the form has
// no changes of its own. A smart inbox deleted elsewhere closes.
watch(
  () => [id.value, existing.value, mail.ready] as const,
  ([, smartInbox, ready], previous) => {
    if (!isNew.value && ready && smartInbox === null) {
      // A delete this page started leaves by itself once the store is done; the inbox is gone from the synced copy
      // before that, and a second navigation here would race it.
      if (removing) {
        return
      }
      // Deleted on another device: nothing is left to save the changes to, so an open question closes and leaving
      // does not ask.
      discardGuard.keep()
      void leave(null, 'replace')
      return
    }
    const switched = previous === undefined || previous[0] !== id.value || previous[1] === null
    if (switched) {
      // Another smart inbox opened here (a leave a delete held): this page is no longer deleting the one it had.
      if (previous !== undefined && previous[0] !== id.value) {
        removing = false
      }
      reset()
      return
    }
    // A newer copy of the same smart inbox (a sync): the form follows it while it holds no changes of its own, without
    // closing an open question. Not while a delete runs: the delete decides what happens to the page.
    if (!saving.value && !deleting.value && !meta.value.dirty) {
      resetForm({ values: saved() })
    }
  },
  { immediate: true },
)

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index])
}

function changes(current: SmartInboxValues): SmartInboxUpdate {
  const original = saved()
  const changed: SmartInboxUpdate = {}
  if (current.name !== original.name) changed.name = current.name
  if (current.instructions !== original.instructions) changed.instructions = current.instructions
  if (!sameList(current.includeSenders, original.includeSenders)) changed.includeSenders = current.includeSenders
  if (!sameList(current.excludeSenders, original.excludeSenders)) changed.excludeSenders = current.excludeSenders
  if (current.verdict !== original.verdict) changed.verdict = current.verdict
  if (current.autoCreateTodo !== original.autoCreateTodo) changed.autoCreateTodo = current.autoCreateTodo
  if (current.batchDelivery !== original.batchDelivery) changed.batchDelivery = current.batchDelivery

  return changed
}

/** The field each part of the form reports its errors on, in the order the page shows them. */
const FIELDS = ['name', 'instructions', 'includeSenders', 'excludeSenders', 'autoCreateTodo'] as const

function fieldOf(path: string): (typeof FIELDS)[number] | null {
  return FIELDS.find((field) => path === field || path.startsWith(`${field}[`) || path.startsWith(`${field}.`)) ?? null
}

/** Moves focus to the first field that says what is wrong; false when no field does. */
async function focusFirstInvalid(): Promise<boolean> {
  await nextTick()
  const shown = new Set(Object.keys(errors.value).map(fieldOf))
  const first = FIELDS.find((field) => shown.has(field))
  const targets: Record<(typeof FIELDS)[number], () => HTMLElement | null> = {
    name: () => nameInput.value,
    instructions: () => instructionsInput.value,
    includeSenders: () => document.getElementById('include-senders'),
    excludeSenders: () => document.getElementById('exclude-senders'),
    autoCreateTodo: () => document.getElementById('auto-create-todo'),
  }
  if (first === undefined) {
    return false
  }
  targets[first]()?.focus()

  return true
}

/**
 * The sentence of the red row for a failure no field shows: the server's own words when it gave some, else the plain
 * connection sentence (the request never arrived, or the answer gave no reason).
 */
function failureText(start: string, retry: string, e: unknown): string {
  const said = serverSaid(e)?.trim()
  if (said) {
    return `${start} ${/[.!?]$/.test(said) ? said : `${said}.`}`
  }

  return `${start} Check your connection and ${retry}.`
}

/** A navigation the page starts itself once the changes are saved, deleted or discarded: the guard does not ask. */
async function navigateOnPurpose<T>(navigate: () => Promise<T>): Promise<T> {
  leavingOnPurpose += 1
  try {
    return await discardGuard.withoutAsking(navigate)
  } finally {
    leavingOnPurpose -= 1
  }
}

/**
 * Back to the list. Focus goes to the link that opens what the user was on (the smart inbox's own link, or New smart
 * inbox), and to the Smart inboxes entry of the settings menu when there is none, so it never drops to the page.
 * Whether to move focus follows where the router is afterwards, not this navigation's own result: another one that
 * reached the list first makes this one a duplicate, and focus must still land.
 */
async function leave(focusOn: string | null, how: 'push' | 'replace' = 'push'): Promise<void> {
  const target = focusOn === null ? null : router.resolve({ name: 'settings-smart-inbox', params: { smartInboxId: focusOn } }).href
  const list = router.resolve(LIST).href
  await navigateOnPurpose(() => (how === 'replace' ? router.replace(LIST) : router.push(LIST)))
  if (router.currentRoute.value.name !== 'settings-smart-inboxes') {
    return
  }
  await nextTick()
  if (document.activeElement !== null && document.activeElement !== document.body) {
    return
  }
  const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')]
  const link = (target === null ? undefined : links.find((candidate) => candidate.getAttribute('href') === target)) ?? links.find((candidate) => candidate.getAttribute('href') === list)
  link?.focus()
}

/**
 * Back and Cancel: a plain click asks first when there are changes, then leaves through `leave`; "Keep editing" stays
 * (the question gives focus back to the link). A click that opens a new tab or window is the browser's.
 */
async function follow(event: MouseEvent): Promise<void> {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return
  }
  event.preventDefault()
  // A delete on its way leaves for the list by itself once it deleted; when it failed the page stays.
  if (deleteOutcome !== null) {
    return
  }
  if (await discardGuard.confirmLeave()) {
    await leave(id.value)
  }
}

const submit = handleSubmit(
  async (current) => {
    saving.value = true
    failure.value = null
    const from = router.currentRoute.value.fullPath
    let target = id.value
    let waitFor: HeldLeave | null = null
    try {
      if (isNew.value) {
        target = (await store.create(current)).id
      } else {
        const changed = changes(current)
        if (Object.keys(changed).length > 0) {
          await store.update(id.value, changed)
        }
      }
      // Saved: the form holds what the server has, so another device's change is followed again.
      resetForm({ values: current })
      // A navigation of the user's waits for this save (asked during it, or held by the question when Save was pressed):
      // the guard lets it go now that the form is saved, with its own kind, and the page does not go to the list.
      waitFor = heldLeave
      if (waitFor === null) {
        await leave(target)
      }
    } catch (e) {
      // What the server refused shows on its field; anything else is the one red row.
      const violations = e instanceof ApiError ? e.violations : {}
      setErrors(violations)
      const onField = Object.keys(violations).some((path) => fieldOf(path) !== null)
      if (!onField || !(await focusFirstInvalid())) {
        failure.value = failureText('Your changes were not saved.', 'save again', e)
      }
    } finally {
      // After a failure a leave that waited is answered by the question about the changes that are left.
      saving.value = false
    }
    if (waitFor !== null) {
      await leaveUnlessGone(waitFor, from, target)
    }
  },
  () => void focusFirstInvalid(),
)

/** The verdict picked in the group; while a save runs the group shows the verdict of the form again. */
function pickVerdict(option: Verdict, event: Event): void {
  if (saving.value) {
    const group = (event.target as HTMLInputElement).closest('.segments')
    for (const radio of group?.querySelectorAll<HTMLInputElement>('input[type="radio"]') ?? []) {
      radio.checked = radio.value === verdict.value
    }
    return
  }
  verdict.value = option
}

function save(): void {
  // An address still typed in a sender list goes with the save (a save from the keyboard does not leave the field
  // first). While a save runs the lists keep it for after.
  includeField.value?.commit()
  excludeField.value?.commit()
  if (canSave.value) {
    void submit()
  }
}

async function askRemoval(): Promise<void> {
  failure.value = null
  // One question at a time: a navigation still waiting on "Discard your changes?" stays here.
  if (asking.value) {
    discardGuard.keep()
  }
  confirmingRemoval.value = true
  await nextTick()
  keepButton.value?.focus()
}

/** Closes the question; focus goes back to the More button that asked it. */
async function keepSmartInbox(): Promise<void> {
  confirmingRemoval.value = false
  await nextTick()
  more.value?.$el.querySelector('button')?.focus()
}

async function remove(): Promise<void> {
  if (saving.value || deleting.value) {
    return
  }
  deleting.value = true
  failure.value = null
  removing = true
  let decide!: (deleted: boolean) => void
  deleteOutcome = new Promise<boolean>((resolve) => {
    decide = resolve
  })
  const from = router.currentRoute.value.fullPath
  let waitFor: HeldLeave | null = null
  try {
    await store.remove(id.value)
    waitFor = heldLeave
    if (waitFor !== null) {
      // The user asked to go elsewhere meanwhile: that navigation goes now, with nothing left to ask about.
      resetForm()
    }
    decide(true)
    if (waitFor === null) {
      await leave(null)
    }
  } catch (e) {
    removing = false
    // A leave asked meanwhile is dropped. The question stays, with focus on its Delete button, so it can be tried
    // again or kept.
    decide(false)
    failure.value = failureText('The smart inbox was not deleted.', 'try again', e)
  } finally {
    deleteOutcome = null
    deleting.value = false
  }
  if (waitFor !== null) {
    await leaveUnlessGone(waitFor, from, null)
  }
}

function choose(item: string): void {
  if (item === 'delete') {
    void askRemoval()
  }
}

function saveShortcut(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    save()
  }
}
</script>

<template>
  <form class="edit" aria-labelledby="edit-title" novalidate @submit.prevent="save" @keydown="saveShortcut">
    <header class="header">
      <RouterLink v-slot="{ href }" :to="LIST" custom>
        <a :href="href" class="back" aria-label="Back to smart inboxes" @click="follow"><AppIcon name="back" /></a>
      </RouterLink>
      <span class="titles">
        <h2 id="edit-title">{{ isNew ? 'New smart inbox' : 'Edit smart inbox' }}</h2>
        <span class="subtitle">{{ existing?.builtin ? 'Built in' : 'Your own' }}, all accounts. Changes apply to new mail and the last 30 days.</span>
      </span>
      <span class="actions">
        <RouterLink v-slot="{ href }" :to="LIST" custom>
          <a :href="href" class="button button-quiet cancel" @click="follow">Cancel</a>
        </RouterLink>
        <button
          type="submit"
          class="button button-primary save"
          :title="SHORTCUT.shown"
          :aria-disabled="canSave ? undefined : 'true'"
          :aria-busy="saving ? 'true' : undefined"
          :aria-keyshortcuts="SHORTCUT.keys"
        >
          Save
        </button>
        <MenuButton v-if="deletable" ref="more" variant="more" label="More for this smart inbox" menu-label="More for this smart inbox" :items="MENU" @choose="choose" />
      </span>
    </header>

    <p v-if="loading" class="state" role="status"><LogoLoader /> Loading…</p>

    <template v-else>
      <AttentionRow v-if="failure" tone="danger" :text="failure" />

      <DiscardQuestion v-if="asking" v-bind="question" @discard="discardGuard.discard()" @keep="discardGuard.keep()" />

      <!-- The look of every in-page confirmation (AccountCard's Remove, DiscardQuestion), not the board's paper card. -->
      <div v-if="confirmingRemoval" class="confirm" role="alertdialog" aria-labelledby="delete-title" aria-describedby="delete-text" @keydown.esc.stop.prevent="keepSmartInbox">
        <p id="delete-title">
          <strong>Delete <span dir="auto">{{ existing?.name }}</span>?</strong>
        </p>
        <p id="delete-text">Its mail is sorted again into the other smart inboxes, on every device.</p>
        <div class="confirm-actions">
          <button type="button" class="button button-danger" :aria-disabled="saving || deleting ? 'true' : undefined" :aria-busy="deleting ? 'true' : undefined" @click="remove">
            Delete smart inbox
          </button>
          <button ref="keepButton" type="button" class="button button-quiet" @click="keepSmartInbox">Keep it</button>
        </div>
      </div>

      <!-- Why the form does not change while a save runs: read with each of its controls. -->
      <span :id="SAVING_ID" hidden>Your changes are being saved.</span>

      <div class="card padded">
        <div class="field">
          <FieldLabel name="name" tag="label" for="smart-inbox-name">Name</FieldLabel>
          <input
            id="smart-inbox-name"
            ref="nameInput"
            v-model="name"
            dir="auto"
            :maxlength="SMART_INBOX_NAME_MAX"
            autocomplete="off"
            :readonly="saving"
            :aria-invalid="errors.name ? 'true' : undefined"
            :aria-describedby="describedWhileSaving(errors.name ? 'smart-inbox-name-error' : null)"
          />
          <span v-if="errors.name" id="smart-inbox-name-error" class="error">{{ errors.name }}</span>
        </div>

        <div class="field">
          <FieldLabel name="instructions" tag="label" for="smart-inbox-instructions">Instructions</FieldLabel>
          <textarea
            id="smart-inbox-instructions"
            ref="instructionsInput"
            v-model="instructions"
            dir="auto"
            rows="3"
            :maxlength="SMART_INBOX_INSTRUCTIONS_MAX"
            :readonly="saving"
            :aria-invalid="errors.instructions ? 'true' : undefined"
            :aria-describedby="describedWhileSaving(errors.instructions ? 'smart-inbox-instructions-error' : 'smart-inbox-instructions-help')"
          />
          <span v-if="errors.instructions" id="smart-inbox-instructions-error" class="error">{{ errors.instructions }}</span>
          <span v-else id="smart-inbox-instructions-help" class="line">Describe in plain words what belongs here. Tresso sorts mail by it.</span>
        </div>
      </div>

      <div class="card padded lists">
        <div class="field">
          <FieldLabel name="includeSenders" tag="label" for="include-senders">Always include</FieldLabel>
          <SenderListField
            id="include-senders"
            ref="includeField"
            v-model="includeSenders"
            :described-by="describedWhileSaving(listError('includeSenders') ? 'include-error' : 'include-help')"
            :invalid="listError('includeSenders') !== null"
            :locked="saving"
            :locked-described-by="SAVING_ID"
          />
          <span v-if="listError('includeSenders')" id="include-error" class="error">{{ listError('includeSenders') }}</span>
          <span v-else id="include-help" class="line">Mail from these always lands here.</span>
        </div>
        <div class="field">
          <FieldLabel name="excludeSenders" tag="label" for="exclude-senders">Never include</FieldLabel>
          <SenderListField
            id="exclude-senders"
            ref="excludeField"
            v-model="excludeSenders"
            :described-by="describedWhileSaving(listError('excludeSenders') ? 'exclude-error' : 'exclude-help')"
            :invalid="listError('excludeSenders') !== null"
            :locked="saving"
            :locked-described-by="SAVING_ID"
          />
          <span v-if="listError('excludeSenders')" id="exclude-error" class="error">{{ listError('excludeSenders') }}</span>
          <span v-else id="exclude-help" class="line">Wins over everything else, the include list too.</span>
        </div>
      </div>

      <div class="card">
        <fieldset class="verdict" aria-describedby="verdict-help">
          <FieldLabel name="verdict" tag="legend">Verdict for matching mail</FieldLabel>
          <div class="segments" :class="{ locked: saving }">
            <label v-for="option in VERDICTS" :key="option" class="segment" :class="{ on: verdict === option }">
              <input
                type="radio"
                name="verdict"
                :value="option"
                :checked="verdict === option"
                class="visually-hidden"
                :aria-disabled="saving ? 'true' : undefined"
                :aria-describedby="describedWhileSaving()"
                @change="pickVerdict(option, $event)"
              />
              <AppIcon :name="option" :size="15" /> {{ verdictLabel(option) }}
            </label>
          </div>
          <span id="verdict-help" class="line">{{ VERDICT_HELP[values.verdict ?? 'do'] }}</span>
        </fieldset>

        <div role="list" aria-label="For matching mail" class="options">
          <!-- Title and line are text only: a wrapping row keeps the switch centred. A refusal goes under the row. -->
          <ListRow wrap>
            <template #title><span id="auto-create-todo-title">Auto-create todos</span></template>
            <template #line>
              <span id="auto-create-todo-help">{{ verdict === 'do' ? 'New unread mail that lands here becomes a todo, linked to the email.' : 'Only available with the Do verdict.' }}</span>
            </template>
            <template #action>
              <ToggleSwitch
                id="auto-create-todo"
                v-model="autoCreateTodo"
                labelledby="auto-create-todo-title"
                :describedby="describedWhileSaving('auto-create-todo-help', errors.autoCreateTodo ? 'auto-create-todo-error' : null)"
                :locked="verdict !== 'do' || saving"
              />
            </template>
            <span v-if="errors.autoCreateTodo" id="auto-create-todo-error" class="error">{{ errors.autoCreateTodo }}</span>
          </ListRow>
          <!-- Its line holds a link, which the plain line of a row does not take: this row keeps the text column. -->
          <ListRow>
            <template #text>
              <span id="batch-delivery-title" class="row-title">Deliver in batches</span>
              <span id="batch-delivery-help" class="line">
                Holds matches until {{ batches.timesLabel ?? 'your next batch time' }}.
                <RouterLink :to="{ name: 'settings-batches' }" class="link">Change batch times</RouterLink>
              </span>
            </template>
            <template #action>
              <ToggleSwitch id="batch-delivery" v-model="batchDelivery" labelledby="batch-delivery-title" :describedby="describedWhileSaving('batch-delivery-help')" :locked="saving" />
            </template>
          </ListRow>
        </div>
      </div>
    </template>
  </form>
</template>

<style scoped>
.edit {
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
.back {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-control);
  color: var(--ink-2);
}
.back:hover {
  background: var(--ground);
}
.titles {
  display: flex;
  flex: 1 1 220px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
h2 {
  margin: 0;
  font: 700 24px/30px var(--font-display);
}
.subtitle,
.line {
  font-size: 13px;
  line-height: 19px;
  font-weight: 400;
  color: var(--ink-2);
}
.state {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  padding: 24px 4px;
  font-size: 14px;
  line-height: 20px;
  color: var(--ink-2);
}
.actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}
.cancel {
  padding: 0 12px;
  color: var(--ink);
}
/* Dimmed while there is nothing to save; it stays focusable, so focus is not lost when a save turns it off. */
.save[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
.save[aria-disabled='true']:hover {
  background: var(--ink);
}
.save[aria-disabled='true']:active {
  transform: none;
}
.card {
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  background: var(--paper);
  box-shadow: inset 0 0 0 1px var(--line);
}
.card.padded {
  gap: 16px;
  padding: 16px;
}
.card.lists {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
}
.field .line {
  font-weight: 400;
}
.error {
  font-size: 13px;
  line-height: 19px;
  font-weight: 500;
  color: var(--danger);
}
.field input {
  height: 36px;
  padding: 0 10px;
  border-color: var(--line-strong);
  background: var(--paper);
}
textarea {
  display: block;
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  background: var(--paper);
  color: var(--ink);
  font: 400 14px/20px var(--font-ui);
  resize: vertical;
}
textarea[aria-invalid='true'] {
  border-color: var(--danger);
}
/* Locked while a save runs, dimmed as every control that is unavailable (Save, the settings pages' fields). */
.field input[readonly],
textarea[readonly],
.segments.locked {
  opacity: 0.4;
  cursor: default;
}
.segments.locked .segment {
  cursor: default;
}
/* A fieldset lays its legend out of the flow of a flex box, so this one stacks as blocks with margins. */
.verdict {
  min-width: 0;
  margin: 0;
  padding: 14px 16px;
  border: 0;
}
.verdict legend {
  float: left;
  width: 100%;
  margin-bottom: 8px;
  padding: 0;
  font-size: 13px;
  line-height: 19px;
  font-weight: 600;
}
.verdict .line {
  display: block;
  margin-top: 8px;
}
.segments {
  clear: left;
  display: inline-flex;
  flex-wrap: wrap;
  max-width: 100%;
  padding: 3px;
  border-radius: 8px;
  background: var(--tile);
}
.segment {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: var(--radius-control);
  color: var(--ink-2);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.segment.on {
  background: var(--paper);
  box-shadow: 0 1px 2px rgb(22 24 29 / 12%);
  color: var(--ink);
}
.segment:focus-within {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.options {
  border-top: 1px solid var(--line);
}
.row-title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--ink);
}
.link {
  color: var(--focus);
  font-weight: 600;
  text-decoration: none;
}
.link:hover {
  text-decoration: underline;
}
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
.confirm-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
/* Delete stays focusable while it works, so focus is not lost; it does nothing until the answer is in. */
.confirm .button[aria-disabled='true'] {
  opacity: 0.4;
  cursor: default;
}
</style>
