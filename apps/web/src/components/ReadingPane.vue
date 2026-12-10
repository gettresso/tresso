<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { classificationReasonText, dueLabel, triagePlacement, unsubscribeOffer, todoSourceMessage, type MessageAction, type SyncedMessage, type SyncedThread, type Todo, handOverStatus, openHandOversOf } from '@tresso/core'
import { errorMessage } from '@/api/errors'
import type { AppliedAction } from '@tresso/core'
import { modalOpen, shortcutAllowed, useMessageActions } from '@/mail/useMessageActions'
import { useConversationCommands } from '@/mail/openConversation'
import { focusMoved } from '@/platform/editing'
import { shortDue, senderName } from '@/mail/format'
import { useComposeStore } from '@/stores/compose'
import { useHandOversStore } from '@/stores/handOvers'
import { useMailStore } from '@/stores/mail'
import { useSelectionStore } from '@/stores/selection'
import { useTodosStore } from '@/stores/todos'
import AppIcon from '@/components/AppIcon.vue'
import ClassificationMenu from '@/components/ClassificationMenu.vue'
import MessageCard from '@/components/MessageCard.vue'
import MenuButton from '@/components/MenuButton.vue'
import UnsubscribeAction from '@/components/UnsubscribeAction.vue'
import LogoLoader from '@/components/LogoLoader.vue'
import KeyShortcut from '@/components/KeyShortcut.vue'

const props = defineProps<{ threadId: string; backTo: string }>()

const mail = useMailStore()
const compose = useComposeStore()
const handOvers = useHandOversStore()
const router = useRouter()
const thread = ref<SyncedThread | null>(null)
const messages = ref<SyncedMessage[]>([])
const folders = computed(() => mail.allFolders)
const expanded = ref(new Set<string>())
const notFound = ref(false)
/**
 * The requests for the delta sent when this conversation opened (see mail.pulledAsOf). A conversation that is not in
 * the copy may just not have arrived yet: a clicked notification can be quicker than the delta, and a pull under way
 * then may have been answered before the conversation reached the server. So it shows as loading until a pull sent
 * after that worked and a read of the copy begun after it still does not find the conversation.
 */
let sentAtOpen = mail.deltaRequestsSent()
/** A read of the copy begun after such a pull did not find the conversation: it is gone. */
const missing = ref(false)
/** Not here, and the pull that would bring it failed (offline, the server unreachable). */
const unreachable = computed(() => notFound.value && !missing.value && mail.syncState === 'error')
/** The conversation a pull was asked for because it was not in the copy, so it is asked once. */
let pulledFor: string | null = null
const actions = useMessageActions()
const { busy, exclusive } = actions
const selection = useSelectionStore()
const moveMenu = ref<InstanceType<typeof MenuButton> | null>(null)
const todosStore = useTodosStore()
/** The todos made from this conversation's emails. */
const todos = ref<Todo[]>([])
const makingTodo = ref(false)
/** The conversation has no todo yet and nothing else is under way: the button shows, and T works, only then. */
const canMakeTodo = computed(() => todos.value.length === 0 && !busy.value && !makingTodo.value)
let unmounted = false

const flagged = computed(() => messages.value.some((message) => message.flags.flagged))
const read = computed(() => messages.value.every((message) => message.flags.seen))
/** Who this conversation is handed over to and still waited on. */
const waitingOn = computed(() => openHandOversOf(mail.handOvers, props.threadId))
// Folders the conversation can move to: its account's, except the ones mail apps manage themselves.
const moveTargets = computed(() =>
  folders.value
    .filter((folder) => folder.mailAccountId === thread.value?.mailAccountId && folder.role !== 'drafts' && folder.role !== 'all')
    .sort((a, b) => a.displayName.localeCompare(b.displayName)),
)
// Junk gets no unsubscribe: confirming the address to a spammer only brings more.
const inSpam = computed(() => {
  const smartInboxId = thread.value?.smartInboxId
  return smartInboxId ? mail.smartInboxes.find((s) => s.id === smartInboxId)?.builtin === 'spam' : false
})
const unsubscribe = computed(() => (inSpam.value ? null : unsubscribeOffer(messages.value, mail.unsubscriptions)))

async function load(): Promise<void> {
  const threadId = props.threadId
  // Taken before the read: a pull that ends while it runs may have stored the conversation after the read looked.
  const afterPull = mail.pulledAsOf > sentAtOpen
  const [result, threadTodos] = await Promise.all([mail.thread(threadId), mail.todosOfThread(threadId)])
  notFound.value = result === null
  // A read begun before such a pull says nothing of whether the conversation is gone, also when it ends after a later
  // read: it leaves that as it is, and reads again when such a pull ended meanwhile.
  if (result !== null) {
    missing.value = false
  } else if (afterPull) {
    missing.value = true
  } else if (mail.pulledAsOf > sentAtOpen) {
    void load()
  }
  if (result === null && pulledFor !== threadId) {
    // Not here (yet): pull now, so it either arrives or is known to be gone.
    pulledFor = threadId
    void mail.syncNow()
  }
  thread.value = result?.thread ?? null
  messages.value = result?.messages ?? []
  todos.value = threadTodos
}

/** Makes a todo of the conversation, titled after its subject; the email keeps one todo however often this runs. */
async function makeTodo(): Promise<void> {
  const source = todoSourceMessage(messages.value, mail.accounts.map((account) => account.emailAddress))
  if (source === null || !canMakeTodo.value) {
    return
  }
  makingTodo.value = true
  try {
    await todosStore.makeFromMessage(source.id)
    if (!unmounted) {
      await load()
    }
  } catch (e) {
    compose.notify({ text: errorMessage(e), tone: 'error' })
  } finally {
    makingTodo.value = false
  }
}

watch(
  () => props.threadId,
  async (threadId) => {
    sentAtOpen = mail.deltaRequestsSent()
    missing.value = false
    await load()
    if (unmounted || threadId !== props.threadId) {
      return
    }
    // Opening a conversation reads it; actions the user takes meanwhile wait for that, so a quick "unread" goes after.
    // It starts before anything else is awaited, so no key can come in between.
    const unread = messages.value.filter((message) => !message.flags.seen).map((message) => message.id)
    if (unread.length > 0) {
      actions.after(run(unread, 'markRead'))
    }
    // Unread messages and the newest one open; read history stays folded.
    const open = new Set(unread)
    const newest = messages.value[messages.value.length - 1]
    if (newest) {
      open.add(newest.id)
    }
    expanded.value = open
  },
  { immediate: true },
)

// New mail in this thread arrives through sync, and todos made or changed elsewhere; reload so they show up.
watch(() => [mail.conversations, mail.todos], load)

// A pull that worked may tell that a conversation not in the copy is gone, which only a read begun after it can say.
watch(
  () => mail.pulledAsOf,
  () => {
    if (notFound.value) {
      void load()
    }
  },
)

const scroller = ref<HTMLElement | null>(null)

function toggle(messageId: string): void {
  const next = new Set(expanded.value)
  const folded = next.delete(messageId)
  if (!folded) {
    next.add(messageId)
  }
  expanded.value = next
  if (folded) {
    void nextTick(() => keepInView(messageId))
  }
}

/**
 * A message folded from its sender line while that line was stuck to the top would leave the reader below it, in
 * the middle of the next message: the folded line goes back to its own place, above the view. This brings it back.
 */
function keepInView(messageId: string): void {
  const view = scroller.value
  const card = view?.querySelectorAll<HTMLElement>(':scope > .column > .message')[messages.value.findIndex((message) => message.id === messageId)]
  if (!view || !card) {
    return
  }
  const above = view.getBoundingClientRect().top - card.getBoundingClientRect().top
  if (above > 0) {
    view.scrollTop -= above
  }
}

/** Archives, trashes or moves the whole conversation and goes back to the list. */
function relocate(action: 'archive' | 'trash' | 'move', folderId?: string): Promise<void> {
  return exclusive(async () => {
    if ((await actions.relocate(messages.value.map((message) => message.id), action, folders.value, folderId)) !== null) {
      await router.push(props.backTo)
    }
  })
}

async function run(messageIds: string[], action: MessageAction): Promise<AppliedAction | null> {
  const applied = await actions.run(messageIds, action)
  if (applied !== null && !unmounted) {
    await load()
  }
  return applied
}

/** Marks the newest message unread and goes back to the list; inside {@link exclusive}. */
async function unreadAndBack(): Promise<void> {
  const newest = messages.value[messages.value.length - 1]
  if (newest && (await run([newest.id], 'markUnread')) !== null) {
    await router.push(props.backTo)
  }
}

function markUnread(): Promise<void> {
  return exclusive(unreadAndBack)
}

function toggleFlag(): Promise<void> {
  return exclusive(async () => {
    if (flagged.value) {
      await run(
        messages.value.filter((message) => message.flags.flagged).map((message) => message.id),
        'unflag',
      )
      return
    }
    const newest = messages.value[messages.value.length - 1]
    if (newest) {
      await run([newest.id], 'flag')
    }
  })
}

/**
 * Marks it unread as U does (and goes back to the list), or reads what is unread. Which of the two is decided once the
 * actions before it are done (reading the conversation on open), so right after opening an unread one it is U.
 */
function toggleRead(): Promise<void> {
  return exclusive(async () => {
    if (read.value) {
      await unreadAndBack()
      return
    }
    await run(
      messages.value.filter((message) => !message.flags.seen).map((message) => message.id),
      'markRead',
    )
  })
}

/** A reply, reply to all or forward of the newest message: the one open at the bottom, as its own buttons do it. */
async function reply(kind: 'reply' | 'replyAll' | 'forward'): Promise<void> {
  const newest = messages.value[messages.value.length - 1]
  if (newest) {
    await compose.openReply(newest, kind)
  }
}

function moveTo(folderId: string): void {
  void relocate('move', folderId)
}

function handOver(): Promise<void> {
  return handOvers.openForThread(props.threadId)
}

/**
 * Do, as D does in triage: the conversation is the user's own to act on (verdict do, this conversation only) and
 * becomes a todo. It stays open, with the todo shown above it.
 */
async function settleDo(): Promise<void> {
  let settled = false
  await exclusive(async () => {
    const current = thread.value
    if (current === null) {
      return
    }
    try {
      // Already Do: only the todo is left to make, so no placement is needed (nor the smart inboxes it is found in).
      if (current.verdict !== 'do') {
        const placement = triagePlacement('do', current.smartInboxId ?? null, mail.smartInboxes)
        if (placement === null) {
          throw new Error('Your smart inboxes have not arrived yet. Try again in a moment.')
        }
        await mail.classifyThread(current.id, placement.smartInboxId, placement.verdict, { remember: false })
      }
    } catch (e) {
      compose.notify({ text: errorMessage(e), tone: 'error' })
      return
    }
    settled = true
  })
  // The todo is made once the verdict is in, outside the guard above (makeTodo waits for nothing else to run).
  if (settled && !unmounted) {
    await makeTodo()
  }
}

/** Noted, as K does in triage: the conversation is read and archived, and the list comes back. */
function settleKnow(): Promise<void> {
  return exclusive(async () => {
    const unread = messages.value.filter((message) => !message.flags.seen).map((message) => message.id)
    // Reading is part of noting, but not worth stopping the archive for when it fails (run says why).
    if (unread.length > 0) {
      await run(unread, 'markRead')
    }
    if ((await actions.relocate(messages.value.map((message) => message.id), 'archive', folders.value, undefined, 'Marked read and archived')) !== null) {
      await router.push(props.backTo)
    }
  })
}

/**
 * Whether the conversation has the user's attention, for its keys and the menu bar's Message items alike (one check, so
 * they cannot drift apart): it is loaded, nothing is being written in the compose window (open and not minimized), no
 * modal dialog and not the folder menu is open, no conversations are selected in the list, no hand-over is written.
 */
function attentive(): boolean {
  // The open dialogs are read from the page, which is not reactive: the focus a dialog takes and gives back is.
  focusMoved()
  return thread.value !== null && !(compose.draft !== null && !compose.minimized) && !modalOpen() && moveMenu.value?.open !== true && !selection.active && handOvers.handingOver === null
}

// D settles as Do, H hands over, K settles as Noted (as in triage); E archives, # trashes, U marks unread, S flags,
// T makes a todo: only when the conversation has the user's attention, and not while they type, hold the key down or
// use a modifier.
function shortcut(event: KeyboardEvent): void {
  if (!shortcutAllowed(event, compose.draft !== null && !compose.minimized) || !attentive()) {
    return
  }
  const action = { d: settleDo, h: handOver, k: settleKnow, e: () => relocate('archive'), '#': () => relocate('trash'), u: markUnread, s: toggleFlag, t: makeTodo }[event.key.toLowerCase()]
  if (action !== undefined) {
    event.preventDefault()
    void action()
  }
}
onMounted(() => window.addEventListener('keydown', shortcut))

// The desktop app's Message menu (platform/menu.ts) runs the same actions as the buttons and keys above, and waits when
// they do (attentive).
useConversationCommands({
  ready: attentive,
  read: () => read.value,
  flagged: () => flagged.value,
  hasTodo: () => todos.value.length > 0,
  reply,
  archive: () => relocate('archive'),
  trash: () => relocate('trash'),
  chooseFolder: async () => {
    await moveMenu.value?.show()
  },
  toggleRead,
  toggleFlag,
  settleDo,
  handOver,
  settleNoted: settleKnow,
  makeTodo,
})

onBeforeUnmount(() => {
  unmounted = true
  window.removeEventListener('keydown', shortcut)
})
</script>

<template>
  <article class="pane" aria-label="Conversation">
    <!-- The way back sits beside the live message, not in it, so it is not read out with every change. -->
    <div v-if="unreachable" class="missing with-back">
      <RouterLink :to="backTo" class="tool back" aria-label="Back to the list"><AppIcon name="back" /></RouterLink>
      <p role="alert">
        This conversation could not be loaded: {{ mail.syncError }}. It opens once Tresso can sync again.
        <button type="button" class="button button-quiet" @click="mail.syncNow()">Try again</button>
      </p>
    </div>
    <div v-else-if="notFound && !missing" class="state with-back">
      <RouterLink :to="backTo" class="tool back" aria-label="Back to the list"><AppIcon name="back" /></RouterLink>
      <p role="status"><LogoLoader /> Loading the conversation…</p>
    </div>
    <p v-if="missing" class="missing">This conversation no longer exists. <RouterLink :to="backTo">Back to the inbox</RouterLink></p>
    <div v-else-if="thread" class="inner">
      <div class="actions" role="group" aria-label="Conversation actions">
        <!-- Below 1100 px the list is hidden while a conversation is open; this is the way back to it. -->
        <RouterLink :to="backTo" class="tool back" aria-label="Back to the list" title="Back to the list"><AppIcon name="back" /></RouterLink>
        <button type="button" class="verdict do" :class="{ current: thread.verdict === 'do' }" :aria-current="thread.verdict === 'do' ? 'true' : undefined" :disabled="busy || makingTodo" aria-keyshortcuts="D" title="Do: make it a todo (D)" @click="settleDo">
          Do <KeyShortcut keys="D" />
        </button>
        <button type="button" class="verdict delegate" :class="{ current: thread.verdict === 'delegate' }" :aria-current="thread.verdict === 'delegate' ? 'true' : undefined" aria-keyshortcuts="H" title="Hand over (H)" @click="handOver">
          Hand over <KeyShortcut keys="H" />
        </button>
        <button type="button" class="verdict know" :class="{ current: thread.verdict === 'know' }" :aria-current="thread.verdict === 'know' ? 'true' : undefined" :disabled="busy" aria-keyshortcuts="K" title="Noted: mark read and archive (K)" @click="settleKnow">
          Noted <KeyShortcut keys="K" />
        </button>
        <span class="divider" aria-hidden="true" />
        <button type="button" class="tool" :disabled="busy" aria-keyshortcuts="E" title="Archive (E)" @click="relocate('archive')"><AppIcon name="archive" label="Archive" /></button>
        <button type="button" class="tool" :disabled="busy" aria-keyshortcuts="#" title="Move to Trash (#)" @click="relocate('trash')"><AppIcon name="trash" label="Move to Trash" /></button>
        <button type="button" class="tool" :disabled="busy" aria-keyshortcuts="U" title="Mark unread (U)" @click="markUnread"><AppIcon name="unread" label="Mark unread" /></button>
        <button type="button" class="tool" :class="{ on: flagged }" :disabled="busy" :aria-pressed="flagged" aria-keyshortcuts="S" :title="flagged ? 'Remove flag (S)' : 'Flag (S)'" @click="toggleFlag">
          <AppIcon name="flag" label="Flag" />
        </button>
        <button v-if="todos.length === 0" type="button" class="tool" :disabled="!canMakeTodo" aria-keyshortcuts="T" title="Make todo, keep the verdict (T)" @click="makeTodo">
          <AppIcon name="todo" label="Make todo" />
        </button>
        <MenuButton
          ref="moveMenu"
          class="move"
          label="Move to"
          menu-label="Move to folder"
          icon="folder"
          :items="moveTargets.map((folder) => ({ id: folder.id, label: folder.displayName }))"
          :disabled="busy"
          @choose="moveTo"
        />
        <UnsubscribeAction class="unsubscribe" :offer="unsubscribe" />
      </div>
      <!-- On a wide window the actions stay put: only what is under them scrolls, and an open message keeps its sender line in view. -->
      <div ref="scroller" class="scroll">
        <div class="column">
          <div class="classification">
            <ClassificationMenu
              :thread-id="thread.id"
              :subject="thread.subject"
              :smart-inbox-id="thread.smartInboxId ?? null"
              :verdict="thread.verdict ?? null"
              show-smart-inbox
            />
            <span v-if="classificationReasonText(thread.classificationReason ?? null)" class="reason">{{ classificationReasonText(thread.classificationReason ?? null) }}</span>
          </div>
          <h2 class="subject">{{ thread.subject || '(no subject)' }}</h2>
          <ul v-if="todos.length > 0" class="todos" aria-label="Todos from this conversation">
            <li v-for="todo in todos" :key="todo.id">
              <RouterLink :to="{ name: 'todo', params: { todoId: todo.id } }" class="todo" :class="{ done: todo.completedAt !== null }">
                <AppIcon name="todo" :size="15" />
                <span class="todo-title">{{ todo.title }}</span>
                <span class="todo-state">{{ dueLabel(todo, new Date()) ?? 'Open' }}</span>
              </RouterLink>
            </li>
          </ul>
          <p v-for="item in waitingOn" :key="item.id" class="handed" :class="{ late: handOverStatus(item) === 'overdue' }">
            <AppIcon name="delegate" />
            <span class="handed-text">
              Handed over to <strong>{{ senderName(item.delegate) }}</strong>, {{ handOverStatus(item) === 'overdue' ? 'was due' : 'due' }} {{ shortDue(item.dueAt) }}
            </span>
            <RouterLink :to="{ name: 'waiting', query: { nudge: item.id } }" class="handed-action">Nudge</RouterLink>
            <button type="button" class="handed-action" @click="handOvers.markDone(item)">Mark done</button>
          </p>
          <MessageCard
            v-for="message in messages"
            :key="message.id"
            :message="message"
            :expanded="expanded.has(message.id)"
            @toggle="toggle(message.id)"
          />
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
/*
 * Solid paper, not glass: mail is written for a white page, so on tinted glass every message stood out as a white
 * box. On paper the mail and the pane are one sheet.
 */
.pane {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--paper);
  box-shadow: var(--glass-edge);
}
.inner {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
/*
 * The board's reading column: 760 px of text at most, so a line of mail stays readable on a wide window. The actions
 * keep to the same column, so they line up with the mail.
 */
.actions,
.column {
  max-width: 840px;
  padding-inline: 40px;
}
.column {
  padding-block: 4px 32px;
}
.actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding-block: 12px;
}
/* The sender line of an open message stays at the top of the scroller for as long as that message is in view. */
.column :deep(.message:not(.collapsed) > .head) {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--paper);
}
/* At the top of the scroller a ring outside the line would be cut off. */
.column :deep(.message:not(.collapsed) > .head:focus-visible) {
  outline-offset: -2px;
}
/* A control reached with Tab is scrolled clear of the stuck sender line (64 px: a 36 px avatar and its padding). */
.scroll {
  scroll-padding-top: 72px;
}
/*
 * On a phone the actions wrap to two or three rows of 44 px: pinned together with a sender line they would leave too
 * little of the screen for the mail. There the whole pane scrolls as one and nothing sticks.
 */
@media (max-width: 760px) {
  .actions,
  .column {
    padding-inline: 16px;
  }
  .column {
    padding-bottom: 16px;
  }
  .inner {
    display: block;
    overflow-y: auto;
  }
  .scroll {
    overflow: visible;
    scroll-padding-top: 0;
  }
  .column :deep(.message:not(.collapsed) > .head) {
    position: static;
  }
}
.tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 36px;
  height: 36px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--radius-control);
  background: transparent;
  color: var(--ink-2);
  font: inherit;
  cursor: pointer;
}
.tool:hover:not(:disabled) {
  background: var(--ground);
  color: var(--ink);
}
.tool:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.tool:disabled {
  opacity: 0.4;
  cursor: default;
}
.move {
  margin-left: 8px;
}
/* The way back to the list; only needed where the list is hidden while a conversation is open (MailView). */
.back {
  display: none;
}
@media (max-width: 1100px) {
  .back {
    display: inline-flex;
  }
}
/* The three verdicts, as triage offers them: each in its verdict's colour, the conversation's current one filled. */
.verdict {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  background: transparent;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.verdict.do {
  color: var(--do);
}
.verdict.delegate {
  color: var(--delegate);
}
.verdict.know {
  color: var(--know);
}
.verdict:hover:not(:disabled) {
  background: var(--ground);
}
.verdict.current {
  border-color: currentcolor;
}
.verdict.do.current {
  background: var(--do-soft);
}
.verdict.delegate.current {
  background: var(--delegate-soft);
}
.verdict.know.current {
  background: var(--know-soft);
}
.verdict:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.verdict:disabled {
  opacity: 0.4;
  cursor: default;
}
.divider {
  width: 1px;
  height: 20px;
  margin: 0 6px;
  background: var(--line-strong);
}
.todos {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 16px;
  padding: 0;
  list-style: none;
}
.todo {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  background: var(--do-soft);
  color: var(--ink);
  font-size: 13px;
  text-decoration: none;
}
.todo-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.todo-state {
  color: var(--ink-2);
}
.todo.done {
  background: transparent;
}
.todo.done .todo-title {
  color: var(--ink-3);
  text-decoration: line-through;
}
.unsubscribe {
  margin-left: auto;
}
.handed {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  margin: 0 0 12px;
  padding: 8px 12px;
  border-radius: var(--radius-control);
  background: var(--delegate-soft);
  color: var(--ink);
  font-size: 13px;
}
.handed.late {
  background: var(--danger-soft);
}
.handed-text {
  flex: 1;
  min-width: 0;
}
.handed-action {
  padding: 0;
  border: 0;
  background: none;
  color: var(--ink);
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}
.tool.on {
  color: var(--delegate);
}
.classification {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-bottom: 8px;
}
.reason {
  font-size: 12px;
  color: var(--ink-2);
}
.subject {
  margin: 0 0 8px;
  font-size: 26px;
  line-height: 34px;
  font-weight: 600;
  /* A subject that is one long token (a link, a tracking id) wraps instead of widening the pane. */
  overflow-wrap: anywhere;
}
.missing,
.state {
  padding: 32px 40px;
  color: var(--ink-2);
}
.with-back {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.with-back p {
  margin: 0;
  /* Level with the 36 px back link. */
  padding-top: 8px;
}
.state p {
  display: flex;
  align-items: center;
  gap: 8px;
}
/* Touch size on a phone for the controls this pane adds. */
@media (max-width: 760px) {
  .back,
  .verdict {
    min-height: 44px;
  }
  .back {
    min-width: 44px;
  }
}
</style>
