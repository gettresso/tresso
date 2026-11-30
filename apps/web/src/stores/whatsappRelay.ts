import { computed, effectScope, ref, shallowRef, watch } from 'vue'
import { defineStore } from 'pinia'
import {
  ChatRelay,
  ChatRelayImportStuck,
  ChatRelayRetryLater,
  ChatRelayStopped,
  chatApiFailure,
  retryDelay,
  labelText,
  LOCAL_CHAT_ACCOUNT,
  LOCAL_CHAT_PREFIX,
  LOCAL_CURSOR,
  LOCAL_HISTORY_THROUGH,
  readHistoryThrough,
  LocalChatBackend,
  LocalChatError,
  localChatId,
  phoneLabel,
  readRelayCursor,
  removeLocalChats,
  removeLocalGroupChats,
  removeServerChatState,
  resetLocalCursor,
  serverClaimKey,
  serverCursorKey,
  ServerChatBackend,
  ChatRelayOtherNumber,
  SessionEndedDuringRequestError,
  setLocalChatAccount,
  setLocalChatState,
  uuidV7,
  BridgeFileTooLarge,
  type ChatBackend,
  type ChatBridge,
  type ChatMediaError,
  type MailStore,
  type RelayProgress,
  type RelayStatusRequest,
  type RelayStep,
  type SenderLookup,
  type ServerChatProblem,
  type SyncedChatAccount,
} from '@tresso/core'
import { useChatApi } from '@/api/chats'
import { isDesktop } from '@/platform/desktop'
import { whatsAppShell, type BridgeState, type WhatsAppConfig, type WhatsAppIdentity } from '@/platform/whatsapp'
import { errorName, IMPORT_DAYS, shellErrorText, STILL_LISTED, type ImportState } from '@/components/chat/whatsappTexts'
import { useAuthStore, type SessionEnd } from '@/stores/auth'
import { ChatActionError, chatActionError, serverChatActions } from '@/stores/chatActions'
import { useMailStore } from '@/stores/mail'
import {
  CARRIED_REPLIES,
  CARRY_COUNTS,
  NO_CARRY_COUNTS,
  keepPendingRemovalOf,
  notePendingRemoval,
  pendingRemoval,
  readCarryCounts,
  setCarryCounts,
  type CarryCounts,
  historyAt,
  storeChange,
  MODE_SWITCH,
  SERVER_ACCOUNT,
  readCarriedReplies,
  readModeSwitch,
  readServerHistory,
  removeServerState,
  resetServerCursor,
  serverAccountIn,
  serverHistoryKey,
  setCarriedReplies,
  setModeSwitch,
  type CarriedReply,
  type ModeSwitch,
  type ServerHistory,
} from '@/stores/whatsappServer'

const DAY = 24 * 60 * 60 * 1000
/** How often the chat count and the last message time are read from the copy while messages come in. */
const CHATS_REFRESH_MS = 5_000
/** The device name when the shell cannot tell it (the config needs one). */
const FALLBACK_DEVICE = 'This Mac'
/** At most this many sender ids in one `names` call (the shell's limit). */
const NAMES_PER_CALL = 500
/** How often the relaying Mac tells the server it is there ("All my devices"), besides at connect and on each change. */
export const HEARTBEAT_MS = 60_000
/** The first wait before a chat whose history mark failed is tried again; doubles up to the maximum. */
const MARK_RETRY_MS = 30_000
const MARK_RETRY_MAX_MS = 10 * 60_000
/** Failures of a history mark that may pass (no network, a 5xx, a wait the server asked for); any other is a refusal. */
const PASSING_MARK_FAILURES: ReadonlySet<string> = new Set(['offline', 'failed', 'wait', 'too_many'])
/** At most this many history marks (requests) per round; the rest follow after MARK_ROUND_MS. */
const MARKS_PER_ROUND = 20
const MARK_ROUND_MS = 1_000
/** The first wait before the store id is checked again after it could not be (busy); doubles up to the maximum. */
const TAKE_UP_RETRY_MS = 2_000
const TAKE_UP_RETRY_MAX_MS = 60_000
/** How long a step of "All my devices" that failed for a passing reason (no network) waits before it is tried again. */
export const SERVER_RETRY_MS = 30_000
/** The longest device and display name the server takes. */
const NAME_MAX = 255
/** Characters that draw nothing; the server takes no format characters in a device or display name. */
const FORMAT_CHARACTERS = /\p{Cf}/gu

export const STOPPED_BRIDGE: BridgeState = { process: 'stopped', port: null, loopbackOnly: null, link: 'unknown', qr: null, error: null }

/** What runs now, so a second click waits for it instead of starting the same thing twice. */
export type WhatsAppTask = 'start' | 'connect' | 'disconnect' | 'groups' | 'notify' | 'cancel' | 'leave' | 'take-back' | 'mode' | 'take-over'

/**
 * The user's yes for a step of "All my devices": to copying the chats to the server (the Copy question), and to relaying
 * while this Mac's or the server's WhatsApp number is not known (UNKNOWN_NUMBER).
 */
export interface RelayConsent {
  copy?: boolean
  number?: boolean
  /** Keep group chats on rather than have them removed from the server (this Mac leaves groups out). */
  keepGroups?: boolean
}

/** Where the chats live: "Only this Mac" or "All my devices". */
export type WhatsAppMode = WhatsAppConfig['mode']

/** Errors of a request to the server that carry no status (the network, a deadline, a session that ended meanwhile). */
const SERVER_FAILURES: ReadonlySet<string> = new Set(['AbortError', 'TimeoutError', 'SessionEndedDuringRequestError', 'SignInRenewalError', 'UnreadableAnswer'])

/** Said when "All my devices" is asked for without the yes to copying the chats. */
export const COPY_FIRST = 'Confirm that your WhatsApp chats may be copied to your Tresso server first.'
/** Said when the account a takeover relied on went from the server meanwhile. */
export const ACCOUNT_GONE =
  'WhatsApp was removed from your Tresso server meanwhile, so nothing was copied. Choose All my devices again to copy your chats there.'

/** Said when a step that reads this Mac's WhatsApp messages again is asked of a Mac that does not relay. */
export const RELAY_ONLY = 'Do this on the Mac that relays WhatsApp: only it reads its WhatsApp messages again.'

/** Said when this Mac is linked to another WhatsApp number than the server's account holds. */
export const OTHER_NUMBER =
  'This Mac is linked to another WhatsApp number than your Tresso server holds. Disconnect WhatsApp on the server first, or link this Mac to the same number.'
/** Asked when this Mac or the server's account does not know its WhatsApp number, before this Mac relays the account. */
export const UNKNOWN_NUMBER =
  'Tresso cannot tell whether this Mac is linked to the same WhatsApp number as your Tresso server. Relay from this Mac only if it is: otherwise its chats go into the wrong account.'
/** The chat value marking that an account's settings were brought together with this Mac's (adoptSettings). */
export const SERVER_ADOPTED = 'server-adopted'

/** Said when the server's WhatsApp account went while this Mac relayed it or showed it (removed on another device). */
export const REMOVED_ELSEWHERE =
  'WhatsApp was disconnected from your Tresso server on another device, so Tresso disconnected it on this Mac too: it unlinked this Mac from your phone and removed the WhatsApp data it kept here.'
/** The same when WhatsApp could not be reached to unlink this Mac (STILL_LISTED follows it). */
export const REMOVED_ELSEWHERE_NOT_UNLINKED =
  'WhatsApp was disconnected from your Tresso server on another device, so Tresso disconnected it on this Mac too and removed the WhatsApp data it kept here.'
/** Said when the connect dialog closed after the phone linked but before WhatsApp was connected: the link was undone. */
export const LINK_UNDONE = 'WhatsApp was not connected, so Tresso unlinked this Mac from your phone again.'

/** A name as the server takes it (no control or format characters, at most 255 characters); null when nothing is left. */
function plainName(value: string | null | undefined): string | null {
  const text = labelText(value ?? '').replace(FORMAT_CHARACTERS, '').trim()
  const cut = [...text].slice(0, NAME_MAX).join('').trim()
  return cut === '' ? null : cut
}

/** The bridge's link as the server keeps it. */
function serverLink(state: BridgeState): RelayStatusRequest['link'] {
  return state.link === 'linked' ? 'linked' : state.link === 'unknown' ? 'unknown' : 'unlinked'
}

/** A step refused for a reason the user can act on; its message is shown as it is. */
class WhatsAppProblem extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WhatsAppProblem'
  }
}

/** This Mac would relay an account while this Mac's or the account's WhatsApp number is not known: the user is asked. */
class UnknownNumber extends WhatsAppProblem {
  constructor() {
    super(UNKNOWN_NUMBER)
    this.name = 'UnknownNumber'
  }
}

function schedule(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

/**
 * WhatsApp on this Mac: the bridge the desktop shell starts (platform/whatsapp.ts) and the relay that brings its messages in
 * (ChatRelay, packages/core/src/chat), in one of two modes the config keeps:
 * - "Only this Mac" (`local`, the WhatsApp plan's WP5): LocalChatBackend writes the chats into the mail copy only.
 * - "All my devices" (`all`, WP10): ServerChatBackend passes them to the user's Tresso server, whose chat account names
 *   the one desktop that relays it; every device (this Mac too) gets the chats through the delta, and replies written
 *   anywhere wait in the server's queue until the relaying Mac sends them. Another desktop in this mode shows the chats
 *   and queues replies, and can take the relay over ("Use this Mac instead").
 * macOS desktop only, and only once WhatsApp was turned on for this Mac (`available`); elsewhere it does nothing.
 *
 * The wiring keeps the rules of docs/ARCHITECTURE.md ("what the desktop wiring must respect", for both backends):
 * - One relay per copy: a new one starts only after the previous one's `stop()` resolved, and so does every removal.
 *   Sign-out does not wait for it: the closing copy refuses writes and the relay stops itself.
 * - The relay runs only while the bridge is linked and the copy has caught up with the server (`mail.synced`); against
 *   the server only once the account is in the copy and a pull ended after it arrived (a chat left out on another
 *   device is known as left out only from its row), and only while the account names this device.
 * - The config is saved first, then the backend is made (or configured) from it, then the copy is changed.
 * - The import date and the device id are set once at connect, kept in the config and never changed by anything else.
 * - Errors are logged with the step and the error's name only, never with what a message or a store holds.
 *
 * A switch between the modes is kept in the copy from its first step to its last (MODE_SWITCH), so a crash, a quit or
 * a sign-out between two steps leaves a state the next start takes up (resumeSwitch); each step is safe to repeat:
 *
 * "Only this Mac" to "All my devices" (and connecting in "All my devices"):
 *   1. The switch is marked (to `all`). Nothing else changed: a start finds the mark and goes on; a connect that never
 *      saved its config is forgotten (the user connects again).
 *   2. The replies still waiting here are noted (CARRIED_REPLIES), while their rows exist; noted again, whole, as long
 *      as the local rows are there, so a crash before step 5 loses none and adds none. The local relay does not run
 *      while the switch is marked, so none of them is sent here meanwhile.
 *   3. PUT chat-accounts/whatsapp with this device: the server makes the account or makes this Mac its relay; repeated
 *      it does the same. The mark gets the account id.
 *   4. The config is saved with the mode `all` (device id and import date unchanged).
 *   5. The local `wa:` rows go (removeLocalChats): only now, after the server accepted the account.
 *   6. The relay's server cursor goes (a first import from 0 with the same import date); a claim kept for the account
 *      stays. The mark goes. The relay starts once the delta brought the account and a pull ended after it.
 *   7. The noted replies are queued on the server one by one, each with a new UUIDv7 kept before it is sent (the
 *      server takes an id at most 10 minutes old, and a repeat of a queued id gets the same reply back), as soon as
 *      their chat came in through the delta (carryReplies). One whose chat never comes is given up once the first
 *      import ended and a pull after it, and counted (`carryCounts`, kept in the copy until the user dismisses them);
 *      one the server says was cancelled (409), or whose id it finds too old (422 on `id`: maybe queued, maybe cancelled)
 *      is counted apart and never sent again under a new id. Replies that were not sent here when the switch began are
 *      not carried: the confirmation says how many, and Settings counts them.
 *
 * "All my devices" to "Only this Mac":
 *   1. The switch is marked (to `local`, with the account id); the relay and the heartbeat stop.
 *   2. A claim this Mac kept is reported first (ServerChatBackend.prepare), so a `sent` result is never dropped.
 *   3. DELETE the account (404 counts as done). The mark says it is removed. A failure in steps 2 or 3 of a switch the
 *      user asked for undoes the mark and leaves "All my devices" as it was; after a crash they are tried again.
 *   4. The config is saved with the mode `local`.
 *   5. What this Mac kept for the account goes (removeServerState), and the local cursor (removeLocalChats).
 *   6. The mark stays until the copy applied the account's removal (its tombstone); then it goes and the local relay
 *      reads the bridge's store from 0.
 *
 * Disconnecting in "All my devices" reports a kept claim, deletes the account, then disconnects as in "Only this Mac".
 * A crash after the DELETE finds the account gone at the next start and disconnects then (REMOVED_ELSEWHERE).
 */
export const useWhatsAppRelayStore = defineStore('whatsappRelay', () => {
  const auth = useAuthStore()
  const mail = useMailStore()
  const commands = whatsAppShell()
  const api = useChatApi()
  /** Chat state and replies on the server, for the leave-out and take-back-in steps (the chat screens use their own). */
  const serverActions = serverChatActions({ api, store: () => mail.currentStore(), now: () => auth.serverNow(), pulled: () => void mail.syncNow() })

  /** WhatsApp can be used here: the desktop app on macOS, turned on. */
  const available = ref(false)
  /** `available` is known. */
  const checked = ref(!isDesktop)
  const deviceName = ref<string | null>(null)
  /** The signed-in user the config belongs to. */
  const userId = ref<string | null>(null)
  /** Null until loaded, and when WhatsApp is not connected for this user. */
  const config = ref<WhatsAppConfig | null>(null)
  const configLoaded = ref(false)
  const bridge = ref<BridgeState>(STOPPED_BRIDGE)
  /** A start was asked for in this session, so a stopped bridge is reported as stopped rather than not started. */
  const bridgeStarted = ref(false)
  const identity = ref<WhatsAppIdentity | null>(null)
  /** The user confirmed the risk in the connect dialog; nothing links before. */
  const riskAccepted = ref(false)
  /** When Tresso saw the phone link (the code was scanned in this session). */
  const linkedHere = ref<string | null>(null)
  const importState = ref<ImportState>('waiting')
  const progress = ref<RelayProgress | null>(null)
  /** Messages a stuck import could not store (ChatRelayImportStuck). */
  const stuckRefused = ref(0)
  /** WhatsApp chats in the copy. */
  const chatCount = ref(0)
  /** The newest chat's last message time in the copy; null without chats. */
  const lastMessageAt = ref<string | null>(null)
  const relayRunning = ref(false)
  /** How long the relay waits because the server asked it to (429, 403), in ms; null for a plain failure. */
  const relayPauseMs = ref<number | null>(null)
  /** The step the relay's last round failed at; null once a round brought something in. */
  const relayFailing = ref<RelayStep | null>(null)
  const busy = ref<WhatsAppTask | null>(null)
  /** The last action's failure, in plain words. */
  const error = ref<string | null>(null)
  /**
   * Raised whenever the chats in the copy changed through this store: the relay stored messages or reported a reply's
   * result, or the user left a chat out, took one back in or changed which chats come in. The chat screens read again
   * on it.
   */
  const revision = ref(0)
  /**
   * While the store is read again after a chat was taken back in or groups were turned on: the moment that began (epoch
   * ms). Rows sent before it are history, rows after it live (LOCAL_HISTORY_THROUGH); null otherwise, also during the
   * first import after connecting, where everything is history.
   */
  const liveFrom = ref<number | null>(null)
  /**
   * What group senders are called, by sender id, as far as this session learned it (the relay's lookups and the chat
   * screens' own, lookUpNames): a message stored before its sender's name was known shows the name once it is. Kept
   * in memory only, never logged.
   */
  const senderNames = shallowRef<ReadonlyMap<string, string>>(new Map())

  // "All my devices" ------------------------------------------------------------------------------------------------
  /** The server's WhatsApp account as the copy holds it (the delta's chatAccounts); null when the copy holds none. */
  const serverAccount = shallowRef<SyncedChatAccount | null>(null)
  /** A switch between the modes under way, as the copy keeps it; null when none is. */
  const modeSwitch = shallowRef<ModeSwitch | null>(null)
  /** Replies that waited here at the switch to "All my devices" and are not on the server's queue yet. */
  const carried = shallowRef<CarriedReply[]>([])
  /** What became of carried replies that did not reach the queue, and replies not carried (CarryCounts, in the copy). */
  const carryCounts = shallowRef<CarryCounts>({ ...NO_CARRY_COUNTS })
  /** Messages the server backend passed over as refused, and results the server would not take (counts only). */
  const serverRefused = ref(0)
  /** This Mac asked the server to make it the relay, and the copy has not caught up with that yet. */
  const takingOver = ref(false)
  /** The action that stopped to ask whether this Mac may relay while a WhatsApp number is not known; null otherwise. */
  const askNumber = ref<WhatsAppTask | null>(null)
  /** A switch taken up after a restart failed for now; it is tried again, and Settings offers to stay on this Mac. */
  const switchFailing = ref(false)
  /** A plain-words notice that is not an action's failure (the account went on another device). */
  const notice = ref<string | null>(null)
  /**
   * A relay call refused this device (409 `not_the_relay`, or the account was gone) while the copy still named it: the
   * relay and the heartbeat stay off until the copy says otherwise (the delta brings who relays now).
   */
  const refusedFor = shallowRef<{ accountId: string; relayDeviceId: string } | null>(null)
  /** The pull count after which the copy has caught up with the delta that brought the account (see caughtUp). */
  const seenAtPull = ref<number | null>(null)
  /** The number the server refused this Mac's bridge for (another than the account's); null when none was refused. */
  const numberRefused = ref<string | null>(null)
  /** The pull count when this copy was first seen in this session: a pull after it is one that worked for this copy. */
  const storePulls = ref<number | null>(null)
  let pulledStore: MailStore | null = null
  /** Which account and device had their settings brought together (SERVER_ADOPTED); the relay waits for it. */
  const adopted = ref<string | null>(null)
  /** While a re-read with live batches runs against the server: what it marks read (ServerHistory). */
  const serverHistory = shallowRef<ServerHistory | null>(null)

  const connected = computed(() => config.value !== null)
  const linked = computed(() => bridge.value.process === 'owned' && bridge.value.link === 'linked')
  const mode = computed<WhatsAppMode | null>(() => config.value?.mode ?? null)
  /** This Mac relays the server's account: "All my devices", and the account in the copy names this device. */
  const relaysHere = computed(() => {
    const current = config.value
    const account = serverAccount.value
    return current !== null && current.mode === 'all' && account !== null && account.relayDeviceId === current.deviceId
  })
  /**
   * The server's account names another device as its relay (it may be this Mac's own earlier one): what Settings names
   * with "Use this Mac instead". Null when there is no account or this Mac relays it.
   */
  const otherRelay = computed(() => {
    const account = serverAccount.value
    if (account === null || relaysHere.value) {
      return null
    }
    return { name: account.relayDeviceName, online: account.relayOnline, offlineSince: account.relayOfflineSince }
  })

  let resolveChecked!: () => void
  const whenChecked = new Promise<void>((resolve) => (resolveChecked = resolve))
  if (!isDesktop) {
    resolveChecked()
  }
  let initialized = false
  let stopListening: (() => void) | null = null
  let stopSessionEnd: (() => void) | null = null
  /** The watchers init starts; dispose stops them. */
  const scope = effectScope(true)
  /** The user before the last change, for the sign-out (the session may be gone by the time it is told). */
  let previousUser: string | null = null
  /** The user the tokens name (auth.knownUserId), for a sign-out before the server said who is signed in. */
  let knownUser: string | null = null
  let userRun = 0

  let relay: ChatRelay | null = null
  /** The local backend the relay runs on ("Only this Mac"); null while none runs, or the relay goes to the server. */
  let backend: LocalChatBackend | null = null
  /** The copy the relay runs on, or is being started on. */
  let relayStore: MailStore | null = null
  /** The server account the relay runs for; null for the local backend (or no relay). */
  let relayAccountId: string | null = null
  /** The heartbeat while this Mac relays the server's account. */
  let heartbeat: { accountId: string; backend: ServerChatBackend; stop: () => void } | null = null
  /** The server state read and acted on, one at a time (refreshServerState); a request during one runs once more. */
  let serverWork: Promise<void> | null = null
  let serverAgain = false
  /** The next try of a server step that failed for a passing reason. */
  let serverRetry: (() => void) | null = null
  /**
   * The requests for the delta sent once the first import against the server ended (mail.deltaRequestsSent): replies
   * to carry give up once a pull sent after that worked (mail.pulledAsOf). A pull already under way then may have been
   * answered before the import's last chats reached the server.
   */
  let importDoneMark: number | null = null
  /** The same once the live re-read reached where it began; its mark goes once a pull sent after that worked. */
  let historyDoneMark: number | null = null
  /**
   * Chats whose history mark failed for a passing reason (markHistory): not tried again before `until` (epoch ms), and
   * marked through `at` even after the re-read ended, until it works or the chat is gone.
   */
  const markBackoff = new Map<string, { tries: number; until: number; at: number }>()
  /** Chats whose history mark the server refused for good during this re-read: not asked again. */
  const droppedMarks = new Set<string>()
  /** No marks before this moment (epoch ms): set by a round that reached MARKS_PER_ROUND. */
  let markHeldUntil = 0

  /** Ends every planned and kept mark: the user left, disconnected, or the session ended. */
  function stopMarks(): void {
    markRound?.cancel()
    markRound = null
    markBackoff.clear()
    droppedMarks.clear()
    markHeldUntil = 0
  }
  /** The next round of marking that was planned (a backoff, or the rest of a bounded round). */
  let markRound: { at: number; cancel: () => void } | null = null

  /** Plans a round of the server state (and its marking) in `ms`, unless one is planned sooner. */
  function scheduleMarkRound(ms: number): void {
    const at = Date.now() + ms
    if (markRound !== null && markRound.at <= at) {
      return
    }
    markRound?.cancel()
    markRound = {
      at,
      cancel: schedule(() => {
        markRound = null
        void refreshServerState()
      }, ms),
    }
  }

  /** Checks of the bridge's store id that failed in a row (takeUpNewStore), and the planned next try. */
  let takeUpTries = 0
  let takeUpRetry: (() => void) | null = null
  /** Raised by every start and stop, so a start overtaken meanwhile gives up. */
  let relayRun = 0
  /** Resolves once every relay stopped so far has finished its round. */
  let stopping: Promise<void> = Promise.resolve()
  /** While a change of the chats runs (groups, connect), no relay may start in between. */
  let held = 0
  let chatsReadAt = 0
  /** The task `run` is doing now, so closing the dialog can wait for it. */
  let runningTask: Promise<void> | null = null
  /** The config changes, in order (updateConfig). */
  let saves: Promise<void> = Promise.resolve()
  /** When the read whose rows the relay stored last began (epoch ms): every row the bridge had stored by then is in. */
  let lastReadAt: number | null = null
  /** When the read under way (or the last one) began, until its rows are stored. */
  let readStartedAt: number | null = null
  /** Sender ids the chat screens asked the store about in this session (lookUpNames), found or not. */
  const askedNames = new Set<string>()

  // ---- Starting ---------------------------------------------------------------------------------------------------

  /** Once, in the desktop app: whether WhatsApp is on here, then the bridge's state and the signed-in user's config. */
  async function init(): Promise<void> {
    if (initialized) {
      return
    }
    initialized = true
    if (!isDesktop) {
      return
    }
    try {
      available.value = await commands.available()
    } catch (cause) {
      console.error('Asking whether WhatsApp is available failed', errorName(cause))
      available.value = false
    }
    checked.value = true
    resolveChecked()
    if (!available.value) {
      return
    }
    try {
      stopListening = await commands.onState(onBridge)
      onBridge(await commands.state())
    } catch (cause) {
      console.error('Reading the WhatsApp bridge state failed', errorName(cause))
    }
    try {
      deviceName.value = (await commands.device()).name
    } catch (cause) {
      console.error('Reading the name of this Mac failed', errorName(cause))
    }
    scope.run(() => {
      watch(
        () => auth.knownUserId,
        (id) => {
          if (id !== null) {
            knownUser = id
          }
        },
        { immediate: true },
      )
      watch(
        () => auth.me?.id ?? null,
        (id) => void userChanged(id),
        { immediate: true },
      )
      watch([config, bridge, () => mail.synced, () => mail.currentStore(), serverAccount, modeSwitch, takingOver, refusedFor, numberRefused, seenAtPull, storePulls, adopted, identity, () => mail.pulls], () => {
        ensureRelay()
        ensureHeartbeat()
      })
      // The number the bridge is linked to goes with the next heartbeat at once, so the server can check it.
      watch(
        () => identity.value?.number ?? null,
        (number) => {
          if (number !== null && heartbeat !== null) {
            void beat()
          }
        },
      )
      // The server's account and the switch marks come with the copy and its pages of the delta.
      watch([() => mail.currentStore(), () => mail.chatChanges, () => mail.pulls, () => mail.synced, configLoaded, () => config.value?.mode], () => void refreshServerState(), { immediate: true })
    })
    stopSessionEnd = auth.onSessionEnd(sessionEnded)
  }

  /** Resolves once `available` is known (at once in the browser). */
  function ready(): Promise<void> {
    return whenChecked
  }

  async function userChanged(id: string | null): Promise<void> {
    if (id === userId.value) {
      return
    }
    const mine = ++userRun
    if (userId.value !== null) {
      previousUser = userId.value
      leaveUser()
    }
    userId.value = id
    if (id === null) {
      return
    }
    try {
      const loaded = await commands.loadConfig(id)
      if (mine !== userRun) {
        return
      }
      config.value = loaded
    } catch (cause) {
      if (mine === userRun) {
        error.value = shellErrorText(cause)
      }
      console.error('Reading the WhatsApp settings failed', errorName(cause))
    } finally {
      if (mine === userRun) {
        configLoaded.value = true
      }
    }
    if (mine !== userRun) {
      return
    }
    await finishPendingRemoval(id)
    if (config.value !== null) {
      try {
        // Only a linked store: a connection that waits for the phone (an earlier version's, or one the phone ended)
        // links again through the connect dialog.
        await startBridge(id, true)
      } catch (cause) {
        error.value = shellErrorText(cause)
        console.error('Starting the WhatsApp bridge failed', errorName(cause))
      }
    } else if (bridge.value.process === 'owned') {
      // A connect flow the page left (a reload while the code showed): the bridge it started stops, and connecting
      // starts again from the risk.
      try {
        onBridge(await commands.stop())
      } catch (cause) {
        console.error('Stopping a WhatsApp bridge nobody connected failed', errorName(cause))
      }
    }
  }

  /**
   * A removal of the server's account this user confirmed (switching to "Only this Mac", Disconnect) that a sign-out cut
   * short: finished now. Gone already counts as done; a failure is tried again at the next sign-in.
   */
  async function finishPendingRemoval(id: string): Promise<void> {
    const accountId = pendingRemoval(id)
    if (accountId === null) {
      return
    }
    try {
      await removeAccountOnServer(accountId)
      notePendingRemoval(id, null)
    } catch (cause) {
      console.error('Finishing the removal of the WhatsApp account from the server failed', errorName(cause))
    }
  }

  /** Forgets the user who left; their relay stops in the background (the shell stops the bridge). */
  function leaveUser(): void {
    stopMarks()
    takeUpRetry?.()
    takeUpRetry = null
    takeUpTries = 0
    void stopRelay()
    stopHeartbeat()
    cancelServerRetry()
    config.value = null
    configLoaded.value = false
    resetFlow()
    resetImport()
  }

  /** The session ended: the relay stops without being waited for, and a sign-out removes the user's config. */
  function sessionEnded(reason: SessionEnd): void {
    stopMarks()
    const id = userId.value ?? previousUser ?? knownUser
    void stopRelay()
    stopHeartbeat()
    cancelServerRetry()
    if (reason === 'signedOut' && id !== null) {
      commands.clearConfig(id).catch((cause: unknown) => console.error('Removing the WhatsApp settings at sign-out failed', errorName(cause)))
    }
  }

  /** The connect flow starts over. A question about an unknown number goes with its words (`error`), never without. */
  function resetFlow(): void {
    identity.value = null
    riskAccepted.value = false
    linkedHere.value = null
    bridgeStarted.value = false
    error.value = null
    askNumber.value = null
  }

  function resetImport(): void {
    senderNames.value = new Map()
    askedNames.clear()
    liveFrom.value = null
    lastReadAt = null
    readStartedAt = null
    importState.value = 'waiting'
    progress.value = null
    stuckRefused.value = 0
    chatCount.value = 0
    lastMessageAt.value = null
    relayFailing.value = null
    serverRefused.value = 0
    importDoneMark = null
    historyDoneMark = null
  }

  // ---- The bridge -------------------------------------------------------------------------------------------------

  function onBridge(state: BridgeState): void {
    const before = bridge.value
    bridge.value = state
    if (state.link === 'linked' && before.link !== 'linked') {
      if (before.link === 'waiting_for_scan') {
        void linkedNow()
      }
      void loadIdentity()
    } else if (state.link === 'unlinked' || state.link === 'waiting_for_scan') {
      identity.value = null
    }
    void syncAccount()
    if (heartbeat !== null && (state.process !== before.process || state.link !== before.link || state.loopbackOnly !== before.loopbackOnly)) {
      void beat()
    }
  }

  /**
   * The code was scanned: remembered for Settings ("Linked 3 days ago"), and saved once WhatsApp is connected. A
   * connection an earlier version made through whatsapp-mcp is linked again now (`moved` goes).
   */
  async function linkedNow(): Promise<void> {
    const at = new Date().toISOString()
    linkedHere.value = at
    const id = userId.value
    if (id !== null && config.value !== null) {
      await updateConfig(id, (current) => ({ ...current, linkedAt: at, moved: false })).catch((cause: unknown) => console.error('Saving the WhatsApp link time failed', errorName(cause)))
    }
  }

  async function loadIdentity(): Promise<void> {
    try {
      identity.value = await commands.identity()
    } catch (cause) {
      console.error('Reading the linked WhatsApp account failed', errorName(cause))
    }
  }

  /**
   * Starts the bridge on this user's store (the shell makes it); one that runs for them already is kept. `linkedOnly`:
   * only when the store holds a session, so nothing shows a QR code the user did not ask for in the connect dialog.
   */
  async function startBridge(id: string, linkedOnly: boolean): Promise<void> {
    bridgeStarted.value = true
    onBridge(await commands.start(id, linkedOnly))
  }

  /** The account row the chat screens read keeps the bridge's state and Notify me (setLocalChatAccount). */
  async function syncAccount(): Promise<void> {
    const store = mail.synced ? mail.currentStore() : null
    const current = config.value
    // "All my devices" keeps the bridge's state on the server's account (the heartbeat), never on a `wa:` row.
    if (store === null || current === null || current.mode !== 'local' || modeSwitch.value !== null) {
      return
    }
    const state = bridge.value
    try {
      await setLocalChatAccount(store, {
        bridge: state.process === 'owned' ? 'running' : 'stopped',
        link: state.link === 'linked' ? 'linked' : state.link === 'unknown' ? 'unknown' : 'unlinked',
        linkedAt: current.linkedAt,
        loopbackOnly: state.loopbackOnly,
        notify: current.notify,
      })
    } catch (cause) {
      console.error('Updating the WhatsApp account on this Mac failed', errorName(cause))
    }
  }

  /** Saves a new config (at connect), and takes it only once the shell kept it. */
  async function saveConfig(id: string, next: WhatsAppConfig): Promise<void> {
    await commands.saveConfig(id, next)
    if (userId.value === id) {
      config.value = next
    }
  }

  /**
   * Changes the saved config, one change after the other and each on the newest one, so two changes made close
   * together (a link seen while a setting is saved) never undo each other. Nothing is changed for another user.
   */
  function updateConfig(id: string, change: (current: WhatsAppConfig) => WhatsAppConfig): Promise<void> {
    const saved = saves.then(async () => {
      const current = config.value
      if (current === null || userId.value !== id) {
        return
      }
      const next = change(current)
      await commands.saveConfig(id, next)
      if (userId.value === id && config.value === current) {
        config.value = next
      }
    })
    saves = saved.catch(() => undefined)
    return saved
  }

  // ---- The relay --------------------------------------------------------------------------------------------------

  /**
   * Where the relay should run now: the copy, and the server account it relays (null for "Only this Mac"); null when it
   * should not run at all.
   */
  function wanted(): { store: MailStore; account: SyncedChatAccount | null } | null {
    const current = config.value
    const store = mail.synced ? mail.currentStore() : null
    if (current === null || store === null || !linked.value || held !== 0 || modeSwitch.value !== null) {
      return null
    }
    if (current.mode === 'local') {
      return { store, account: null }
    }
    const account = serverAccount.value
    if (
      account === null ||
      !relaysHere.value ||
      takingOver.value ||
      refusedNow(account) ||
      !caughtUp() ||
      adopted.value !== adoptionKey(account.id, current.deviceId) ||
      otherNumber(account, identity.value) ||
      (numberRefused.value !== null && numberRefused.value === (identity.value?.number ?? ''))
    ) {
      return null
    }
    return { store, account }
  }

  /**
   * The copy has caught up with the delta that brought the server's account: a pull of this copy worked in this session
   * (a copy whose first pull failed is still marked synced, but holds only what it had), and one ended after the account
   * arrived.
   */
  function caughtUp(): boolean {
    return storePulls.value !== null && mail.pulls > storePulls.value && seenAtPull.value !== null && mail.pulls > seenAtPull.value
  }

  /** The adoption mark of an account and this device (SERVER_ADOPTED). */
  function adoptionKey(accountId: string, deviceId: string): string {
    return `${accountId}:${deviceId}`
  }

  /**
   * The bridge on this Mac is linked to another WhatsApp number than the server's account holds: its chats would land in
   * that account and its waiting replies would go out from this number. Null when they match or either is not known.
   */
  function otherNumber(account: SyncedChatAccount | null, who: WhatsAppIdentity | null): boolean {
    return account !== null && account.address !== null && who !== null && who.number !== '' && who.number !== account.address
  }

  /** A relay call refused this device for this account, and the copy still says what it said then. */
  function refusedNow(account: SyncedChatAccount): boolean {
    const refused = refusedFor.value
    return refused !== null && refused.accountId === account.id && refused.relayDeviceId === account.relayDeviceId
  }

  function ensureRelay(): void {
    if (config.value?.mode === 'all' && relaysHere.value && otherNumber(serverAccount.value, identity.value)) {
      // Said where the user looks (Settings); the relay stays off until the numbers match again.
      error.value = OTHER_NUMBER
    }
    const want = wanted()
    const accountId = want?.account?.id ?? null
    if (want !== null && want.store === relayStore && accountId === relayAccountId) {
      return
    }
    if (relayStore !== null) {
      void stopRelay()
    }
    if (want !== null) {
      void startRelay(want.store, want.account)
    }
  }

  /** Stops the relay; resolves once it finished the round under way (and every relay stopped before). */
  function stopRelay(): Promise<void> {
    relayRun++
    const stopped = relay
    relay = null
    backend = null
    relayStore = null
    relayAccountId = null
    relayRunning.value = false
    if (stopped !== null) {
      stopping = stopping.then(() => stopped.stop()).catch(() => undefined)
    }
    return stopping
  }

  async function startRelay(store: MailStore, account: SyncedChatAccount | null): Promise<void> {
    const mine = ++relayRun
    relayStore = store
    relayAccountId = account?.id ?? null
    await stopping
    const current = config.value
    if (mine !== relayRun || current === null) {
      return
    }
    let who: WhatsAppIdentity | null = null
    try {
      who = await commands.identity()
    } catch (cause) {
      console.error('Reading the linked WhatsApp account failed', errorName(cause))
    }
    if (mine !== relayRun) {
      return
    }
    identity.value = who ?? identity.value
    let made: ChatBackend
    let local: LocalChatBackend | null = null
    if (account === null) {
      local = new LocalChatBackend(
        store,
        { includeGroups: current.includeGroups, leftOut: current.leftOut, importSince: Date.parse(current.importSince) },
        { number: who?.number ?? null, name: who?.name ?? null, deviceId: current.deviceId, deviceName: current.deviceName },
        Date.now,
      )
      made = local
      try {
        // The relay prepares too; doing it here first makes the account row, so the bridge's state lands on it.
        await local.prepare()
      } catch (cause) {
        logRelayError(cause, 'prepare')
      }
      if (mine !== relayRun) {
        return
      }
      await syncAccount()
    } else {
      if (otherNumber(account, who)) {
        // Never relay one number's chats into another's account.
        relayStore = null
        relayAccountId = null
        error.value = OTHER_NUMBER
        return
      }
      try {
        const serverBackend = new ServerChatBackend({
          api,
          store,
          accountId: account.id,
          deviceId: current.deviceId,
          importSince: Date.parse(current.importSince),
          onProblem: (kind) => serverProblem(mine, kind),
        })
        made = fenced(serverBackend, store, account.id)
        // Chats left out here that the server does not know yet go to it as left-out chats, so every device leaves them
        // out; until their rows are in the copy, the fence keeps them here. A failure is tried again at the next start.
        void handOverLeftOut(serverBackend, store, account.id)
      } catch (cause) {
        // A device id or import date the server would refuse in every call: nothing to relay with.
        logRelayError(cause, 'prepare')
        relayStore = null
        relayAccountId = null
        error.value = 'The WhatsApp settings on this Mac cannot be used with your Tresso server. Disconnect WhatsApp and connect it again.'
        return
      }
    }
    const checked = await takeUpNewStore(store, account?.id ?? null, current)
    if (mine !== relayRun) {
      return
    }
    if (!checked) {
      // Not started on a store whose change could not be checked: it would be read as live. Tried again with a backoff;
      // from the third try Settings says reading fails for now.
      relayStore = null
      relayAccountId = null
      takeUpTries++
      if (takeUpTries >= 3) {
        relayFailing.value = 'read'
      }
      takeUpRetry?.()
      takeUpRetry = schedule(() => {
        takeUpRetry = null
        ensureRelay()
      }, Math.min(TAKE_UP_RETRY_MS * 2 ** (takeUpTries - 1), TAKE_UP_RETRY_MAX_MS))
      return
    }
    if (takeUpTries >= 3 && relayFailing.value === 'read') {
      // The failure said while the store could not be checked is over.
      relayFailing.value = null
    }
    takeUpTries = 0
    await readImportState(store)
    if (mine !== relayRun) {
      return
    }
    backend = local
    relay = new ChatRelay({
      bridge: chatBridge(),
      backend: reporting(made, mine),
      now: Date.now,
      schedule,
      onProgress: (next) => progressed(mine, store, next),
      onError: (cause, step) => failed(mine, cause, step),
      onStopped: (reason) => stoppedItself(mine, reason),
    })
    relayRunning.value = true
    relay.start()
  }

  /**
   * The bridge's store is another one than the cursor read (the phone linked anew: an earlier version's whatsapp-mcp
   * store gave way to Tresso's own, or Disconnect and a new link made a new one). Its history sync brings the last weeks
   * again, plus chats Tresso never saw. The rule, in both modes the one of the first import after connecting: rows sent
   * before the moment the phone linked are history, and a chat that is new or had nothing unread at the change is read
   * through that moment (a chat with unread messages keeps them); rows sent after it are live. The re-read ends as that
   * first import does: once the relay caught up with the new store and it stayed quiet a minute.
   * - "Only this Mac": the store is read from 0 as a first import with the moment as `history-through`
   *   (resetLocalCursor).
   * - "All my devices": the cursor keeps the old store id with a first import under way, so the relay reads the new
   *   store from 0 with the same quiet rule; the server answers `known` for what it holds and honours the flag only
   *   while its own history import runs (ChatIngestor), so the history is marked read by chat state changes instead
   *   (markHistory), for every chat but those that had unread messages at the change (an `all` scope).
   * A renumbered store (VACUUM) reads the same way, which changes nothing that was read. Resolves true once the check
   * was made (whatever it found), false when it could not be (the store busy or unreadable): the relay then does not
   * start, and tries again later.
   */
  async function takeUpNewStore(store: MailStore, accountId: string | null, current: WhatsAppConfig): Promise<boolean> {
    try {
      const value = await store.chatMeta(accountId === null ? LOCAL_CURSOR : serverCursorKey(accountId))
      const cursor = value === null ? null : readRelayCursor(value)
      if (cursor === null || cursor.storeId === '') {
        return true
      }
      const page = await commands.read(0, 1)
      if (page.storeId === cursor.storeId) {
        return true
      }
      // The link seen in this session first (its save may still be under way), else the saved one, else now.
      const seen = linkedHere.value ?? current.linkedAt
      const linkedAt = seen === null ? Number.NaN : Date.parse(seen)
      const at = Number.isNaN(linkedAt) ? Date.now() : linkedAt
      if (accountId === null) {
        await resetLocalCursor(store, at)
        return true
      }
      const before = readServerHistory(await store.chatMeta(serverHistoryKey(accountId)))
      if (storeChange(before)?.storeId === page.storeId) {
        // Taken up already (a restart before the new store's first cursor write): the unread list stays the one made
        // before any of its history landed.
        return true
      }
      if (cursor.firstImport === null) {
        // The relay's own first import ended, but the server's may still be open when no live batch went since
        // connecting: an empty live batch closes it, so messages that come during the re-read are live there too
        // (pushed when fresh and unread), as on this Mac.
        await api.relayMessages(accountId, { deviceId: current.deviceId, firstImport: false, chats: [], messages: [] })
      }
      const unread = (await store.chats()).filter(({ chat, unread }) => chat.chatAccountId === accountId && unread > 0).map(({ chat }) => chat.jid)
      const scopes = [...(before?.scopes ?? []).filter((scope) => !('all' in scope)), { all: true as const, at, unread, storeId: page.storeId }]
      await store.setChatMeta(serverHistoryKey(accountId), JSON.stringify({ scopes, throughRowid: before?.throughRowid ?? 0 } satisfies ServerHistory))
      await store.setChatMeta(serverCursorKey(accountId), JSON.stringify({ ...cursor, rowid: 0, firstImport: { through: 0, ranFor: 0, quietFor: 0 } }))
      return true
    } catch (cause) {
      if (cause !== 'busy') {
        logRelayError(cause, 'read')
      }
      return false
    }
  }

  /** A problem the server backend went past: counted for Settings (counts only, nothing of the rows). */
  function serverProblem(mine: number, kind: ServerChatProblem): void {
    console.warn('The WhatsApp relay passed over a refusal of the server', kind)
    if (mine === relayRun) {
      serverRefused.value++
    }
  }

  /**
   * The moment a re-read begins from (resetLocalCursor's `liveFrom`): the start of the last read whose rows were stored,
   * so a message that came in between that read and the reset still counts as live; now when no read was stored yet.
   */
  function resetMoment(): number {
    return lastReadAt ?? Date.now()
  }

  /**
   * The server backend with what this Mac holds back on top of what the server's rows say: the chats the user left out
   * here that the server has no chat row for yet (left out before the switch, or before they ever came in), and groups
   * while this Mac's config leaves them out. A chat the server holds as taken in again (`leftOut` false) is taken.
   * Nothing of them leaves the Mac, also in the first import after a switch.
   */
  function fenced(made: ServerChatBackend, store: MailStore, accountId: string): ChatBackend {
    return {
      prepare: () => made.prepare(),
      async settings() {
        const base = await made.settings()
        const current = config.value
        const leftOut = new Set(base.leftOut)
        for (const jid of current?.leftOut ?? []) {
          if ((await store.chatByJid(accountId, jid))?.leftOut !== false) {
            leftOut.add(jid)
          }
        }
        return { ...base, includeGroups: base.includeGroups && (current?.includeGroups ?? false), leftOut }
      },
      ingest: (chats, messages, firstImport) => made.ingest(chats, messages, firstImport),
      cursor: () => made.cursor(),
      setCursor: (cursor) => made.setCursor(cursor),
      claimNext: () => made.claimNext(),
      report: (reply, result) => made.report(reply, result),
      replyFile: (reply) => made.replyFile(reply),
      claimMedia: () => made.claimMedia(),
      deliverMedia: (request, content, sha256) => made.deliverMedia(request, content, sha256),
      failMedia: (request, error) => made.failMedia(request, error),
    }
  }

  /**
   * The backend as the relay uses it, telling the chat screens each reply's result: the list's last message time and the
   * pane's reply state move as soon as a reply was sent or refused, not only after the next stored message.
   */
  function reporting(made: ChatBackend, mine: number): ChatBackend {
    return {
      prepare: () => made.prepare(),
      settings: () => made.settings(),
      ingest: (chats, messages, firstImport) => made.ingest(chats, messages, firstImport),
      cursor: () => made.cursor(),
      async setCursor(cursor) {
        await made.setCursor(cursor)
        // The rows of that read are stored now.
        lastReadAt = readStartedAt ?? lastReadAt
      },
      claimNext: () => made.claimNext(),
      async report(reply, result) {
        await made.report(reply, result)
        if (mine === relayRun) {
          revision.value++
        }
      },
      replyFile: (reply) => made.replyFile(reply),
      claimMedia: () => made.claimMedia(),
      deliverMedia: (request, content, sha256) => made.deliverMedia(request, content, sha256),
      failMedia: (request, error) => made.failMedia(request, error),
    }
  }

  /** Keeps the names a lookup found (a name, else the number), so stored messages without one show it. */
  function learnNames(found: Record<string, SenderLookup>): void {
    const next = new Map(senderNames.value)
    for (const [id, lookup] of Object.entries(found)) {
      const name = lookup?.name?.trim() ? lookup.name : lookup?.number ? phoneLabel(lookup.number) : null
      if (name !== null && next.get(id) !== name) {
        next.set(id, name)
      }
    }
    if (next.size !== senderNames.value.size || [...next].some(([id, name]) => senderNames.value.get(id) !== name)) {
      senderNames.value = next
    }
  }

  /**
   * For the chat screens: looks up group senders whose messages carry no name (stored before the name was known), once
   * per session each; what is found lands in `senderNames`.
   */
  async function lookUpNames(ids: readonly string[]): Promise<void> {
    const due = [...new Set(ids)].filter((id) => !askedNames.has(id) && !senderNames.value.has(id))
    if (config.value === null || due.length === 0) {
      return
    }
    for (const id of due) {
      askedNames.add(id)
    }
    try {
      for (let start = 0; start < due.length; start += NAMES_PER_CALL) {
        learnNames(await commands.names(due.slice(start, start + NAMES_PER_CALL)))
      }
    } catch (cause) {
      // Asked again in a later session; the relay's own lookups may find it meanwhile.
      console.error('Looking up WhatsApp sender names failed', errorName(cause))
    }
  }

  /** The shell's bridge commands as the relay needs them (docs/ARCHITECTURE.md, the relay's wiring rules). */
  function chatBridge(): ChatBridge {
    return {
      async read(afterRowid, limit) {
        const started = Date.now()
        try {
          const page = await commands.read(afterRowid, limit)
          readStartedAt = started
          return page
        } catch (cause) {
          // The bridge writes to its store just now: this round is skipped, the next one reads.
          if (cause === 'busy') {
            return null
          }
          throw cause
        }
      },
      async names(ids) {
        const found = await commands.names(ids)
        learnNames(found)
        return found
      },
      // Rejects only when the shell refused the request before the bridge saw it; no timeout here may reject.
      async send(recipient, text, file) {
        const result = await commands.send(recipient, text, file ?? null)
        return result.ok ? { ok: true } : { ok: false, error: result.message }
      },
      // A file the user asked for on another device: the shell's refusals become the reason the server records.
      async download(chatJid, waId) {
        try {
          const file = await commands.download(waId, chatJid)
          return { ok: true, file: { path: file.path, sha256: file.sha256, size: file.size, verified: file.verified } }
        } catch (cause) {
          const error = mediaRefusal(cause)
          if (error === null) {
            throw cause
          }
          return { ok: false, error }
        }
      },
      async file(path) {
        try {
          return await commands.file(path)
        } catch (cause) {
          throw cause === 'too_large' ? new BridgeFileTooLarge() : cause
        }
      },
      stage: (content, name) => commands.stageFile(content, name),
      discard: (path) => commands.discardFile(path),
    }
  }

  /** The import's state and the copy's chats, for the relay that runs now (local, or to the server account). */
  async function readImportState(store: MailStore, accountId: string | null = relayAccountId): Promise<void> {
    try {
      if (accountId === null) {
        liveFrom.value = readHistoryThrough(await store.chatMeta(LOCAL_HISTORY_THROUGH))
      } else {
        serverHistory.value = readServerHistory(await store.chatMeta(serverHistoryKey(accountId)))
        liveFrom.value = historyStart(serverHistory.value)
      }
      const value = await store.chatMeta(accountId === null ? LOCAL_CURSOR : serverCursorKey(accountId))
      const cursor = value === null ? null : readRelayCursor(value)
      importState.value = value === null ? 'waiting' : cursor !== null && cursor.firstImport !== null ? 'reading' : 'done'
      await readChats(store, true)
    } catch (cause) {
      logRelayError(cause, 'read')
    }
  }

  /** The earliest moment a live re-read against the server marks read through; null when none runs. */
  function historyStart(history: ServerHistory | null): number | null {
    return history === null ? null : Math.min(...history.scopes.map((scope) => scope.at))
  }

  /** The chat account whose chats this Mac shows: `wa:account`, or the server's in "All my devices". */
  function shownAccountId(): string | null {
    return config.value?.mode === 'all' ? (serverAccount.value?.id ?? null) : LOCAL_CHAT_ACCOUNT
  }

  /** The chat count and the last message time, from the copy; at most every few seconds unless `now`. */
  async function readChats(store: MailStore, now = false): Promise<void> {
    if (!now && Date.now() - chatsReadAt < CHATS_REFRESH_MS) {
      return
    }
    chatsReadAt = Date.now()
    const accountId = shownAccountId()
    const shown = (await store.chats()).filter(({ chat }) => chat.chatAccountId === accountId)
    chatCount.value = shown.length
    lastMessageAt.value = shown[0]?.chat.lastMessageAt ?? null
  }

  function progressed(mine: number, store: MailStore, next: RelayProgress): void {
    if (mine !== relayRun) {
      return
    }
    const ended = importState.value !== 'done' && !next.firstImport
    if (progress.value === null || next.stored !== progress.value.stored || next.chats !== progress.value.chats) {
      revision.value++
    }
    progress.value = next
    relayFailing.value = null
    relayPauseMs.value = null
    importState.value = next.firstImport ? 'reading' : 'done'
    if (!next.firstImport && relayAccountId === null) {
      // Against the server a re-read is live throughout; its mark ends in markHistory.
      liveFrom.value = null
    }
    if (ended && relayAccountId !== null) {
      // The history is on the server: replies whose chat a pull sent from now on does not bring will not come.
      importDoneMark = mail.deltaRequestsSent()
    }
    readChats(store, ended).catch((cause: unknown) => logRelayError(cause, 'read'))
    if (relayAccountId !== null && (serverHistory.value !== null || carried.value.length > 0)) {
      void refreshServerState()
    }
  }

  function failed(mine: number, cause: unknown, step: RelayStep): void {
    logRelayError(cause, step)
    if (mine !== relayRun) {
      return
    }
    relayFailing.value = step
    relayPauseMs.value = cause instanceof ChatRelayRetryLater ? retryDelay(cause) : null
    if (cause instanceof ChatRelayImportStuck) {
      importState.value = 'stuck'
      stuckRefused.value = cause.refused
    }
  }

  /**
   * The relay stopped by itself (the copy closes, the chats were removed, or the server said this Mac no longer relays
   * the account or that the account is gone): it starts again only on a change. Against the server the copy is pulled
   * at once, so it learns who relays now (or that the account went); until it does, the relay stays off for this account.
   */
  function stoppedItself(mine: number, reason: unknown): void {
    if (mine !== relayRun) {
      return
    }
    console.info('The WhatsApp relay stopped', errorName(reason))
    const accountId = relayAccountId
    relay = null
    backend = null
    // A later change (the bridge, the copy, the config) may start one again, also on the same copy.
    relayStore = null
    relayAccountId = null
    relayRunning.value = false
    if (accountId !== null && reason instanceof ChatRelayOtherNumber) {
      refuseNumber()
    } else if (accountId !== null && reason instanceof ChatRelayStopped) {
      refuse(accountId)
    }
  }

  /**
   * The server says the bridge here is linked to another number than the account's (409 `other_number` on a status or a
   * batch): relay and heartbeat stay off for this number, and Settings says why. Linking another number lifts it.
   */
  function refuseNumber(): void {
    numberRefused.value = identity.value?.number ?? ''
    error.value = OTHER_NUMBER
    void stopRelay()
    stopHeartbeat()
  }

  /** The number the bridge is linked to as the server takes it (5 to 20 digits); null when not known. */
  function knownNumber(who: WhatsAppIdentity | null): string | null {
    return who !== null && /^[0-9]{5,20}$/.test(who.number) ? who.number : null
  }

  /**
   * Hands the chats left out in the config that the server has no row for to the server as left-out chats, and lets go
   * of a config entry once its left-out row is in the copy (then the server's row keeps it out on every device; until
   * then the fence does, so there is never a moment where neither does).
   */
  async function handOverLeftOut(made: ServerChatBackend, store: MailStore, accountId: string): Promise<void> {
    const missing: string[] = []
    for (const jid of config.value?.leftOut ?? []) {
      if ((await store.chatByJid(accountId, jid)) === null) {
        missing.push(jid)
      }
    }
    if (missing.length === 0) {
      return
    }
    try {
      await made.handOverLeftOut(missing)
      void mail.syncNow()
    } catch (cause) {
      console.error('Handing the chats left out to the server failed; trying again at the next start', errorName(cause))
    }
  }

  /** The config's left-out entries whose left-out row the copy holds now: the server keeps them out, the entry goes. */
  async function releaseHandedOver(store: MailStore, id: string, accountId: string): Promise<void> {
    const current = config.value
    if (current === null || current.leftOut.length === 0) {
      return
    }
    const held: string[] = []
    for (const jid of current.leftOut) {
      if ((await store.chatByJid(accountId, jid))?.leftOut === true) {
        held.push(jid)
      }
    }
    if (held.length > 0) {
      await updateConfig(id, (latest) => ({ ...latest, leftOut: latest.leftOut.filter((jid) => !held.includes(jid)) }))
    }
  }

  /** The server refused this device for the account: off until the copy names the relay anew, and a pull now. */
  function refuse(accountId: string): void {
    const account = serverAccount.value
    if (account !== null && account.id === accountId) {
      refusedFor.value = { accountId, relayDeviceId: account.relayDeviceId }
    }
    void mail.syncNow()
  }

  function logRelayError(cause: unknown, step: RelayStep): void {
    console.error(`The WhatsApp relay failed at ${step}`, errorName(cause))
  }

  // ---- "All my devices": the server's account, the switches, the heartbeat -------------------------------------------

  /** Reads the server's account and the switch marks from the copy, then acts on them; one at a time. */
  function refreshServerState(): Promise<void> {
    if (serverWork !== null) {
      serverAgain = true
      return serverWork
    }
    serverWork = (async () => {
      try {
        do {
          serverAgain = false
          await readServerState()
        } while (serverAgain)
      } finally {
        serverWork = null
      }
    })()
    return serverWork
  }

  async function readServerState(): Promise<void> {
    const store = mail.currentStore()
    if (store !== pulledStore) {
      // A copy (re)opened: only a pull from now on says it caught up with the server.
      pulledStore = store
      storePulls.value = store === null ? null : mail.syncState === 'syncing' ? mail.pulls - 1 : mail.pulls
    }
    if (store === null || !available.value) {
      serverAccount.value = null
      modeSwitch.value = null
      carried.value = []
      serverHistory.value = null
      seenAtPull.value = null
      adopted.value = null
      return
    }
    try {
      const [account, switching, replies, adoption, counts] = await Promise.all([
        serverAccountIn(store),
        store.chatMeta(MODE_SWITCH).then(readModeSwitch),
        store.chatMeta(CARRIED_REPLIES).then(readCarriedReplies),
        store.chatMeta(SERVER_ADOPTED),
        store.chatMeta(CARRY_COUNTS).then(readCarryCounts),
      ])
      if (store !== mail.currentStore()) {
        return
      }
      adopted.value = adoption
      if (JSON.stringify(counts) !== JSON.stringify(carryCounts.value)) {
        carryCounts.value = counts
      }
      if (account?.id !== serverAccount.value?.id || seenAtPull.value === null) {
        // Caught up once a pull ends after this one: the one under way, or the next when none runs.
        seenAtPull.value = account === null ? null : mail.syncState === 'syncing' ? mail.pulls : mail.pulls - 1
      }
      if (JSON.stringify(account) !== JSON.stringify(serverAccount.value)) {
        serverAccount.value = account
      }
      if (JSON.stringify(switching) !== JSON.stringify(modeSwitch.value)) {
        modeSwitch.value = switching
      }
      if (JSON.stringify(replies) !== JSON.stringify(carried.value)) {
        carried.value = replies
      }
      const history = account === null ? null : readServerHistory(await store.chatMeta(serverHistoryKey(account.id)))
      if (JSON.stringify(history) !== JSON.stringify(serverHistory.value)) {
        serverHistory.value = history
        if (relayAccountId !== null) {
          liveFrom.value = historyStart(history)
        }
      }
      await reconcile(store)
    } catch (cause) {
      console.error('Reading the WhatsApp server state failed', errorName(cause))
      retryServerLater()
    }
  }

  function retryServerLater(): void {
    if (serverRetry !== null) {
      return
    }
    serverRetry = schedule(() => {
      serverRetry = null
      void refreshServerState()
    }, SERVER_RETRY_MS)
  }

  function cancelServerRetry(): void {
    serverRetry?.()
    serverRetry = null
  }

  /**
   * Puts right what the copy says: a switch left half done, an account removed or taken over elsewhere, replies to
   * carry over, history to mark read. Only between the user's own actions (they do the same steps themselves) and once
   * the copy caught up with the server; a step that fails for a passing reason is tried again a little later.
   */
  async function reconcile(store: MailStore): Promise<void> {
    const id = userId.value
    if (busy.value !== null || held > 0 || !mail.synced || id === null || !configLoaded.value) {
      return
    }
    const current = config.value
    if (modeSwitch.value !== null) {
      await resumeSwitch(store, id, modeSwitch.value)
      return
    }
    if (current === null || current.mode !== 'all') {
      return
    }
    await checkAccount(store, id, current)
    if (config.value?.mode === 'all') {
      await adoptSettings(store, id)
      const account = serverAccount.value
      if (account !== null && caughtUp()) {
        await releaseHandedOver(store, id, account.id)
      }
      await carryReplies(store)
      await markHistory(store)
    }
  }

  /**
   * "Chats to bring in" and "Notify me" in "All my devices". Before this Mac relays an account (after connecting, a
   * switch or a takeover) the stricter of its config and the account wins (groups off, notify off): PATCHed to the server
   * and saved in the config, then marked (SERVER_ADOPTED); the relay waits for that mark, so groups this Mac left out never
   * go up in between. From then on the account is the one source for every device: the config follows it.
   */
  async function adoptSettings(store: MailStore, id: string): Promise<void> {
    const current = config.value
    const account = serverAccount.value
    if (current === null || account === null || !caughtUp() || takingOver.value) {
      return
    }
    const key = adoptionKey(account.id, current.deviceId)
    if (relaysHere.value && adopted.value !== key) {
      const includeGroups = current.includeGroups && account.includeGroups
      const notify = current.notify && account.notify
      try {
        if (account.includeGroups !== includeGroups || account.notify !== notify) {
          const answered = await server(() => api.updateAccount(account.id, { includeGroups, notify }))
          await store.putChatAccount(answered)
          serverAccount.value = answered
        }
        if (current.includeGroups !== includeGroups || current.notify !== notify) {
          await updateConfig(id, (latest) => ({ ...latest, includeGroups, notify }))
        }
        await store.setChatMeta(SERVER_ADOPTED, key)
        adopted.value = key
      } catch (cause) {
        console.error('Bringing the WhatsApp settings together with the server failed; trying again', errorName(cause))
        retryServerLater()
      }
      return
    }
    if (current.includeGroups !== account.includeGroups || current.notify !== account.notify) {
      await updateConfig(id, (latest) => ({ ...latest, includeGroups: account.includeGroups, notify: account.notify }))
    }
  }

  /** A failure that trying again does not change: another number, or the server refusing this session or request. */
  function refusedForGood(cause: unknown): boolean {
    if (cause instanceof WhatsAppProblem && !(cause instanceof UnknownNumber)) {
      return true
    }
    return cause instanceof ChatActionError && (cause.code === 'other_number' || cause.code === 'no_access' || cause.code === 'refused')
  }

  /** Undoes a switch to "All my devices" the server took nothing of: the mark and the noted replies go. */
  async function undoSwitchToAll(store: MailStore): Promise<void> {
    await writeSwitch(store, null)
    await writeCarried(store, [])
    if (carryCounts.value.notSent > 0) {
      const next = { ...carryCounts.value, notSent: 0 }
      await setCarryCounts(store, next)
      carryCounts.value = next
    }
    switchFailing.value = false
    if (config.value?.mode === 'all') {
      // A connect in "All my devices" that never reached the server: nothing is connected.
      const id = userId.value
      if (id !== null) {
        await commands.clearConfig(id)
        if (userId.value === id) {
          config.value = null
        }
      }
    }
  }

  /**
   * Settings, while a switch to "All my devices" cannot finish: "Stay on Only this Mac". Undone when the server took
   * nothing yet; once it made the account, chats may be on the server, which only Disconnect removes: it says so.
   */
  function stayLocal(): Promise<boolean> {
    return run('mode', async () => {
      const store = mail.currentStore()
      const switching = modeSwitch.value
      if (store === null || switching?.to !== 'all') {
        return
      }
      if (switching.accountId !== null) {
        throw new WhatsAppProblem('Your Tresso server took the switch already, so chats may be on it. Disconnect WhatsApp to remove them from the server and every device.')
      }
      await undoSwitchToAll(store)
    })
  }

  /** Writes the switch mark, and keeps it in memory, so the relay and the heartbeat see it at once. */
  async function writeSwitch(store: MailStore, value: ModeSwitch | null): Promise<void> {
    await setModeSwitch(store, value)
    modeSwitch.value = value
    if (value === null) {
      switchFailing.value = false
    }
  }

  async function writeCarried(store: MailStore, replies: CarriedReply[]): Promise<void> {
    await setCarriedReplies(store, replies)
    carried.value = replies
  }

  /** Takes up a switch a crash, a quit or a sign-out interrupted, from where its mark says it is. */
  async function resumeSwitch(store: MailStore, id: string, switching: ModeSwitch): Promise<void> {
    if (switching.to === 'all' && config.value === null) {
      // A connect that never saved its config: nothing was made with it here. The user connects again.
      await writeSwitch(store, null)
      await writeCarried(store, [])
      return
    }
    if (switching.to === 'local' && switching.cleared) {
      // Only the copy's removal of the account is awaited; nothing to stop or to ask.
      await finishLocalSwitch(store)
      return
    }
    try {
      await holding(async () => {
        await stopRelay()
        if (switching.to === 'all') {
          // The user confirmed the number before the mark was written, and the mark keeps whether copying was confirmed.
          await stepsToAll(store, id, true, switching.copy)
        } else {
          await stepsToLocal(store, id, switching)
        }
      })
    } catch (cause) {
      console.error('Finishing the switch of where WhatsApp chats live failed', errorName(cause))
      if (switching.to === 'all' && modeSwitch.value?.to === 'all' && modeSwitch.value.accountId === null && refusedForGood(cause)) {
        // The server will never take it (another number, no access): nothing was made with it, so it is undone.
        await undoSwitchToAll(store)
        error.value = cause instanceof Error ? cause.message : null
        return
      }
      switchFailing.value = true
      retryServerLater()
    }
  }

  /**
   * The steps to "All my devices" from wherever the mark says the switch is (the class comment lists them). The config
   * must be saved already (a connect) or be the local one (a switch). Throws when the server cannot be asked; a step
   * done before stays done and the mark says so.
   */
  async function stepsToAll(store: MailStore, id: string, numberConfirmed: boolean, copyConfirmed: boolean): Promise<void> {
    const current = config.value
    if (current === null) {
      return
    }
    // Who the bridge is linked to, against the account the copy holds (if any), before anything changes.
    const who = await linkedIdentity()
    checkNumber(serverAccount.value, who, numberConfirmed)
    // Without the yes to copying, only the account the copy holds now may be relayed (see putAccount).
    const expected = serverAccount.value?.id ?? null
    if (!copyConfirmed && expected === null) {
      throw new WhatsAppProblem(COPY_FIRST)
    }
    if (modeSwitch.value?.to !== 'all') {
      await writeSwitch(store, { to: 'all', accountId: null, copy: copyConfirmed })
    }
    if ((await store.chatAccounts()).some((account) => account.id === LOCAL_CHAT_ACCOUNT)) {
      // The local rows are there: the replies waiting in them are what goes over, whole (a repeat notes the same), and
      // the replies that were not sent are counted (they go with the rows).
      await writeCarried(store, await waitingHere(store))
      const notSent = await notSentHere(store)
      if (notSent !== carryCounts.value.notSent) {
        const next = { ...carryCounts.value, notSent }
        await setCarryCounts(store, next)
        carryCounts.value = next
      }
    }
    takingOver.value = true
    try {
      const account = await putAccount(current, who, expected, copyConfirmed)
      refusedFor.value = null
      await writeSwitch(store, { to: 'all', accountId: account.id, copy: copyConfirmed })
      await store.setChatMeta(SERVER_ACCOUNT, account.id)
      // The chats left out here go to the server as left-out chats now, as part of the switch: this Mac is the relay
      // from the PUT on (the relay guard asks for the device only, not a running bridge), so a Mac that takes over
      // before this one ever relayed knows them too. A failure leaves the switch marked, and it is tried again.
      const leftOut = config.value?.leftOut ?? []
      if (leftOut.length > 0) {
        try {
          await new ServerChatBackend({ api, store, accountId: account.id, deviceId: current.deviceId, importSince: Date.parse(current.importSince) }).handOverLeftOut(leftOut)
        } catch (cause) {
          throw chatActionError(cause, 'change')
        }
      }
      // This Mac's settings and the account's are brought together before the relay starts (adoptSettings).
      await store.setChatMeta(SERVER_ADOPTED, null)
      adopted.value = null
      if (config.value?.mode !== 'all') {
        await updateConfig(id, (latest) => ({ ...latest, mode: 'all' }))
      }
      // Only now that the server took the account: the chats copied here go (the delta brings the server's).
      await removeLocalChats(store)
      // A first import from 0 with the same import date; a claim this Mac kept for the account stays to be reported.
      await store.setChatMeta(serverCursorKey(account.id), null)
      await store.setChatMeta(serverHistoryKey(account.id), null)
      await writeSwitch(store, null)
      resetImport()
      revision.value++
      // The account (and who relays it) comes with the next pull; until then nothing compares the relay's device.
      await mail.syncNow()
    } finally {
      takingOver.value = false
    }
  }

  /**
   * PUT chat-accounts/whatsapp with this device. Without the yes to copying, the user agreed to relay the account the
   * copy held (`expected`): when the server answers with another one (that account was removed meanwhile and the PUT made
   * a new, empty one), the new one is removed again and the user is asked to choose "All my devices" with Copy.
   */
  async function putAccount(current: WhatsAppConfig, who: WhatsAppIdentity | null, expected: string | null, copyConfirmed: boolean): Promise<SyncedChatAccount> {
    const account = await server(() =>
      api.connect({
        deviceId: current.deviceId,
        deviceName: plainName(current.deviceName) ?? FALLBACK_DEVICE,
        address: knownNumber(who),
        displayName: plainName(who?.name),
        includeGroups: current.includeGroups,
        notify: current.notify,
      }),
    )
    if (!copyConfirmed && account.id !== expected) {
      try {
        await removeAccountOnServer(account.id)
      } catch (cause) {
        console.error('Removing an account made without the yes to copying failed', errorName(cause))
      }
      throw new WhatsAppProblem(ACCOUNT_GONE)
    }
    return account
  }

  /** Who this Mac is linked to; null when it cannot tell. */
  async function linkedIdentity(): Promise<WhatsAppIdentity | null> {
    try {
      const who = await commands.identity()
      identity.value = who ?? identity.value
      return who
    } catch (cause) {
      console.error('Reading the linked WhatsApp account failed', errorName(cause))
      return null
    }
  }

  /**
   * Before this Mac relays an account that exists: refuses another number than the account's, and asks the user when
   * either number is not known (UnknownNumber, which the screens answer by asking and calling again with the yes).
   */
  function checkNumber(account: SyncedChatAccount | null, who: WhatsAppIdentity | null, confirmed: boolean): void {
    if (account === null) {
      return
    }
    if (otherNumber(account, who)) {
      throw new WhatsAppProblem(OTHER_NUMBER)
    }
    if (!confirmed && (account.address === null || who === null || who.number === '')) {
      throw new UnknownNumber()
    }
  }

  /** The replies in the local rows that were not sent (`failed`): they are not carried to the server. */
  async function notSentHere(store: MailStore): Promise<number> {
    let count = 0
    for (const { chat } of await store.chats()) {
      if (chat.chatAccountId === LOCAL_CHAT_ACCOUNT) {
        count += ((await store.chat(chat.id))?.outgoing ?? []).filter((row) => row.status === 'failed').length
      }
    }
    return count
  }

  /** For the switch's confirmation: how many replies on this Mac were not sent and are not carried over. */
  async function notCarried(): Promise<number> {
    const store = mail.currentStore()
    return store === null || config.value?.mode !== 'local' ? 0 : notSentHere(store)
  }

  /** The replies waiting in the local rows, by chat JID, oldest first. */
  async function waitingHere(store: MailStore): Promise<CarriedReply[]> {
    return (await store.waitingOutgoing())
      .filter((row) => row.chatAccountId === LOCAL_CHAT_ACCOUNT && row.chatId.startsWith(LOCAL_CHAT_PREFIX))
      .map((row) => ({ jid: row.chatId.slice(LOCAL_CHAT_PREFIX.length), text: row.text, id: null }))
  }

  /**
   * The steps to "Only this Mac" from wherever the mark says the switch is (the class comment lists them). Throws when
   * the server cannot be asked before the account is removed; the mark then says how far it got.
   */
  async function stepsToLocal(store: MailStore, id: string, switching: Extract<ModeSwitch, { to: 'local' }>): Promise<void> {
    const current = config.value
    if (current === null) {
      await writeSwitch(store, null)
      return
    }
    stopHeartbeat()
    let step = switching
    if (!step.removed) {
      if (modeSwitch.value === null) {
        await writeSwitch(store, step)
      }
      // The chats left out on any device stay left out here: none is dropped from the config on the way back.
      const left = (await store.leftOutChats(step.accountId)).map((chat) => chat.jid)
      if (left.some((jid) => !current.leftOut.includes(jid))) {
        await updateConfig(id, (latest) => ({ ...latest, leftOut: [...new Set([...latest.leftOut, ...left])] }))
      }
      await settleClaim(store, step.accountId, current.deviceId)
      await removeConfirmed(id, step.accountId)
      step = { ...step, removed: true }
      await writeSwitch(store, step)
    }
    if (!step.cleared) {
      if (config.value?.mode !== 'local') {
        await updateConfig(id, (latest) => ({ ...latest, mode: 'local' }))
      }
      await removeServerState(store, step.accountId)
      await writeCarried(store, [])
      // The local relay reads the bridge's store from 0, once the copy applied the removal (finishLocalSwitch).
      await removeLocalChats(store)
      step = { ...step, cleared: true }
      await writeSwitch(store, step)
      resetImport()
      revision.value++
      await mail.syncNow()
    }
    await finishLocalSwitch(store)
  }

  /** The last step to "Only this Mac": the mark goes once the copy holds the server's account no more. */
  async function finishLocalSwitch(store: MailStore): Promise<void> {
    const switching = modeSwitch.value
    if (switching?.to !== 'local' || !switching.removed) {
      return
    }
    const still = (await store.chatAccounts()).some((account) => account.id === switching.accountId)
    if (!still) {
      await writeSwitch(store, null)
    }
  }

  /** DELETE the account; one already gone is what was wanted. */
  async function removeAccountOnServer(accountId: string): Promise<void> {
    try {
      await api.removeAccount(accountId)
    } catch (cause) {
      if (cause instanceof SessionEndedDuringRequestError) {
        throw cause
      }
      if (chatApiFailure(cause)?.status !== 404) {
        throw chatActionError(cause, 'change')
      }
    }
  }

  /**
   * The removal the user confirmed (Remove, Disconnect). Noted outside the copy while the request runs, so a sign-out
   * during it (which deletes the copy and ends the request) is finished at the next sign-in of the same user. Any other
   * failure is said and nothing more happens: the note goes, so a removal that failed is never done later unasked.
   */
  async function removeConfirmed(id: string, accountId: string): Promise<void> {
    notePendingRemoval(id, accountId)
    try {
      await removeAccountOnServer(accountId)
    } catch (cause) {
      if (!(cause instanceof SessionEndedDuringRequestError) && userId.value === id) {
        notePendingRemoval(id, null)
      }
      throw cause
    }
    notePendingRemoval(id, null)
  }

  /**
   * Reports a claim this Mac kept for the account (ServerChatBackend.prepare): its kept result, or `unconfirmed`. A
   * former relay may still report `sent: true` for its own claim, so a reply that went out is never failed for want of
   * its report. Done when the server took it, or when it never will (the account is gone, or the result is one a
   * former relay may not report). Throws when it should be tried again (no network, 5xx, a pause asked for).
   */
  async function settleClaim(store: MailStore, accountId: string, deviceId: string): Promise<void> {
    if ((await store.chatMeta(serverClaimKey(accountId))) === null) {
      return
    }
    let former: ServerChatBackend
    try {
      former = new ServerChatBackend({ api, store, accountId, deviceId, importSince: 0 })
    } catch {
      // A device id the server never took: no claim can be this device's.
      await store.setChatMeta(serverClaimKey(accountId), null)
      return
    }
    try {
      await former.prepare()
    } catch (cause) {
      if (!(cause instanceof ChatRelayStopped)) {
        throw cause
      }
      // The account is gone, or the server takes no result but `sent` from a former relay: its sweep fails the reply.
      await store.setChatMeta(serverClaimKey(accountId), null)
    }
  }

  /**
   * In "All my devices", with no switch under way: notes the account this Mac knows, and acts when it changed elsewhere.
   * - Another device relays it now (after this Mac's own takeover only once the copy shows it): the relay stops (wanted),
   *   a claim this Mac kept is reported first, then what it kept for the account goes.
   * - It is gone from the copy: the server is asked; gone there too, WhatsApp is disconnected on this Mac as well.
   */
  async function checkAccount(store: MailStore, id: string, current: WhatsAppConfig): Promise<void> {
    if (takingOver.value) {
      return
    }
    const known = await store.chatMeta(SERVER_ACCOUNT)
    const account = serverAccount.value
    if (account !== null) {
      if (known !== account.id) {
        await store.setChatMeta(SERVER_ACCOUNT, account.id)
        if (known !== null) {
          await removeServerState(store, known)
        }
      }
      if (account.relayDeviceId !== current.deviceId && caughtUp()) {
        await formerRelay(store, account.id, current.deviceId)
      }
      return
    }
    if (known === null || mail.syncState === 'syncing') {
      return
    }
    let accounts: SyncedChatAccount[]
    try {
      accounts = await api.accounts()
    } catch (cause) {
      console.error('Asking the server for the WhatsApp account failed', errorName(cause))
      retryServerLater()
      return
    }
    if (accounts.some((candidate) => candidate.id === known)) {
      // The copy is behind; a later pull brings it.
      return
    }
    await removedElsewhere(store, id, known)
  }

  /** This Mac relayed the account and another device does now: report a kept claim, then forget the relay's state. */
  async function formerRelay(store: MailStore, accountId: string, deviceId: string): Promise<void> {
    const kept = (await store.chatMeta(serverCursorKey(accountId))) !== null || (await store.chatMeta(serverClaimKey(accountId))) !== null
    if (!kept) {
      return
    }
    await holding(async () => {
      await stopRelay()
      try {
        await settleClaim(store, accountId, deviceId)
      } catch (cause) {
        console.error('Reporting the reply this Mac was sending failed; trying again', errorName(cause))
        retryServerLater()
        return
      }
      await removeServerChatState(store, accountId)
      await store.setChatMeta(serverHistoryKey(accountId), null)
      resetImport()
    })
  }

  /** The server's account went (disconnected on another device): WhatsApp is disconnected here too. */
  async function removedElsewhere(store: MailStore, id: string, accountId: string): Promise<void> {
    await holding(async () => {
      await stopRelay()
      stopHeartbeat()
      await removeServerState(store, accountId)
      await writeCarried(store, [])
      // Disconnected on another device: unlinked here as Disconnect does (the shell logs the device out first).
      const { unlinked } = await commands.disconnect(id)
      if (userId.value === id) {
        config.value = null
      }
      resetFlow()
      resetImport()
      notice.value = unlinked ? REMOVED_ELSEWHERE : `${REMOVED_ELSEWHERE_NOT_UNLINKED} ${STILL_LISTED}`
      revision.value++
    })
  }

  /**
   * Queues the replies carried over from "Only this Mac" once their chat is in the copy, oldest first, each with a UUIDv7
   * kept before it is sent: a repeat with the same id gets the same reply back; an id the server finds too old (422 on
   * `id`) was never queued and gets a new one. A reply whose chat is left out, or that the server refuses for good, is
   * given up and counted; one whose chat never came is given up once the first import ended and a pull sent after that
   * worked.
   */
  async function carryReplies(store: MailStore): Promise<void> {
    const account = serverAccount.value
    if (account === null || carried.value.length === 0 || !caughtUp()) {
      return
    }
    let list = [...carried.value]
    const drop = async (reply: CarriedReply, why: keyof CarryCounts): Promise<void> => {
      list = list.filter((entry) => entry !== reply)
      await countCarry(store, why)
      await writeCarried(store, list)
    }
    for (const reply of list) {
      const chat = await store.chatByJid(account.id, reply.jid)
      if (chat === null) {
        continue
      }
      if (chat.leftOut) {
        await drop(reply, 'lost')
        continue
      }
      let sending = reply
      if (sending.id === null) {
        // Kept before it is sent: a crash after the server stored it sends the same id again, which it answers with the
        // same reply.
        sending = { ...reply, id: uuidV7(auth.serverNow()) }
        list = list.map((entry) => (entry === reply ? sending : entry))
        await writeCarried(store, list)
      }
      try {
        const queued = await api.queueReply(chat.id, { id: sending.id!, text: sending.text })
        await store.putChatOutgoing([queued])
        list = list.filter((entry) => entry !== sending)
        await writeCarried(store, list)
        revision.value++
      } catch (cause) {
        const failure = chatApiFailure(cause)
        if (failure?.status === 409 && failure.code === 'cancelled') {
          await drop(sending, 'cancelled')
          continue
        }
        if (failure?.status === 422 && failure.violationPaths.includes('id')) {
          // The id is too old for the server to queue it now, and it may have been queued (and cancelled) before: never
          // made new, so a reply the user cancelled elsewhere is never sent after all.
          await drop(sending, 'unsure')
          continue
        }
        if (failure !== null && (failure.status === 404 || failure.status === 409 || failure.status === 422)) {
          await drop(sending, 'lost')
          continue
        }
        console.error('Carrying a waiting reply over to the server failed; trying again', errorName(cause))
        retryServerLater()
        return
      }
    }
    if (list.length > 0 && importDoneMark !== null && mail.pulledAsOf > importDoneMark) {
      for (const reply of list) {
        if ((await store.chatByJid(account.id, reply.jid)) === null) {
          await drop(reply, 'lost')
        }
      }
    }
  }

  async function countCarry(store: MailStore, why: keyof CarryCounts, by = 1): Promise<void> {
    const next = { ...carryCounts.value, [why]: carryCounts.value[why] + by }
    await setCarryCounts(store, next)
    carryCounts.value = next
  }

  /**
   * Taking the relay over would remove the account's group chats from the server for every device: this Mac leaves
   * groups out, the account does not, and the stricter setting wins (adoptSettings). The confirmation says so.
   */
  const groupsWouldGo = computed(() => config.value !== null && config.value.includeGroups === false && serverAccount.value?.includeGroups === true)

  /**
   * "All my devices" copies the chats to the server: refused without the user's yes to that (the Copy question), unless
   * the server holds the chats already (an account in the copy: this Mac takes the relay over).
   */
  function requireCopyConsent(consent: RelayConsent): void {
    if (consent.copy !== true && serverAccount.value === null) {
      throw new WhatsAppProblem(COPY_FIRST)
    }
  }

  /** Settings: the line about replies not carried over was read. */
  async function dismissCarryCounts(): Promise<void> {
    const store = mail.currentStore()
    if (store !== null) {
      await setCarryCounts(store, NO_CARRY_COUNTS)
    }
    carryCounts.value = { ...NO_CARRY_COUNTS }
  }

  /**
   * Settings: the replies carried over that still wait for their chat are not wanted any more. Those not sent yet go;
   * one that may have reached the server (it has an id) is cancelled there too (gone already: fine).
   */
  function cancelCarried(): Promise<boolean> {
    return run('cancel', async () => {
      const store = mail.currentStore()
      if (store === null) {
        return
      }
      for (const reply of carried.value) {
        if (reply.id !== null) {
          try {
            await api.cancelReply(reply.id)
          } catch (cause) {
            if (chatApiFailure(cause)?.status !== 404) {
              throw chatActionError(cause, 'reply')
            }
          }
        }
      }
      await writeCarried(store, [])
    })
  }

  /**
   * A live re-read against the server (a chat taken back in, groups on again): marks the history of its chats read
   * through the moment it began, by a chat state change, as their rows come in. The mark goes once the relay read
   * past where it began and a pull sent after that found nothing more to mark.
   */
  async function markHistory(store: MailStore): Promise<void> {
    const account = serverAccount.value
    if (account === null) {
      return
    }
    const history = serverHistory.value
    const now = Date.now()
    let marked = 0
    let requests = 0
    let more = false
    // Held after a round that reached the cap: the rest follows MARK_ROUND_MS later, not with the pull its own requests
    // started.
    const held = now < markHeldUntil
    const present = new Set<string>()
    for (const { chat } of held ? [] : await store.chats()) {
      if (chat.chatAccountId !== account.id) {
        continue
      }
      present.add(chat.id)
      if (chat.leftOut || droppedMarks.has(chat.id)) {
        // A chat left out is never marked (its history does not come); one the server refused for good is not asked
        // again.
        continue
      }
      // The re-read's own mark, and one a passing failure kept alive past its end.
      const waiting = markBackoff.get(chat.id)
      const atNow = history === null ? null : historyAt(history, chat)
      const at = atNow === null ? (waiting?.at ?? null) : Math.max(atNow, waiting?.at ?? atNow)
      if (at === null || (chat.readThrough !== null && Date.parse(chat.readThrough) >= at)) {
        markBackoff.delete(chat.id)
        continue
      }
      if (waiting !== undefined && waiting.until > now) {
        continue
      }
      if (requests >= MARKS_PER_ROUND) {
        more = true
        break
      }
      requests++
      try {
        await serverActions.setState(chat.id, { readThrough: new Date(at).toISOString() })
        markBackoff.delete(chat.id)
        marked++
      } catch (cause) {
        const code = cause instanceof ChatActionError ? cause.code : null
        if (code !== null && PASSING_MARK_FAILURES.has(code) === false) {
          // A refusal that will not change (the chat is not on the server, no access, refused): dropped for this chat.
          markBackoff.delete(chat.id)
          droppedMarks.add(chat.id)
          console.error('Marking the history of a chat read was refused; not asking again', errorName(cause))
          continue
        }
        // A passing failure (no network, 5xx, wait): not again at once (each try is a request and a pull, and the pull
        // would start the next round); this chat waits a backoff that doubles up to a cap, also past the end of the
        // re-read, until it works or the chat is gone. The others go on.
        const tries = (waiting?.tries ?? 0) + 1
        const wait = Math.min(MARK_RETRY_MS * 2 ** (tries - 1), MARK_RETRY_MAX_MS)
        markBackoff.set(chat.id, { tries, until: now + wait, at })
        console.error('Marking the history of a chat read failed; trying again later', errorName(cause))
        scheduleMarkRound(wait)
      }
    }
    if (!held && !more) {
      // A chat that is gone takes its kept mark with it.
      for (const chatId of markBackoff.keys()) {
        if (!present.has(chatId)) {
          markBackoff.delete(chatId)
        }
      }
    }
    if (marked > 0) {
      revision.value++
    }
    if (more) {
      // Bounded work per round: the rest in the next one, MARK_ROUND_MS later.
      markHeldUntil = now + MARK_ROUND_MS
      scheduleMarkRound(MARK_ROUND_MS)
      return
    }
    if (held || history === null) {
      return
    }
    const value = await store.chatMeta(serverCursorKey(account.id))
    const cursor = value === null ? null : readRelayCursor(value)
    // A store change ends with the new store's first import (caught up and quiet); another re-read where it began.
    const change = storeChange(history)
    const reading = change !== null ? cursor === null || cursor.storeId !== change.storeId || cursor.firstImport !== null : cursor === null || cursor.rowid < history.throughRowid
    if (reading) {
      historyDoneMark = null
      return
    }
    if (historyDoneMark === null) {
      historyDoneMark = mail.deltaRequestsSent()
      return
    }
    if (mail.pulledAsOf > historyDoneMark && marked === 0) {
      await store.setChatMeta(serverHistoryKey(account.id), null)
      serverHistory.value = null
      historyDoneMark = null
      // Marks a passing failure kept stay in markBackoff and go on after the re-read; the refused ones are forgotten.
      droppedMarks.clear()
      if (relayAccountId !== null) {
        liveFrom.value = null
      }
    }
  }

  /** Runs a server request; any failure becomes a ChatActionError in plain words. */
  async function server<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (cause) {
      throw chatActionError(cause, 'change')
    }
  }

  /** The heartbeat runs while this Mac relays the server's account, whatever the bridge does (it reports that too). */
  function ensureHeartbeat(): void {
    const current = config.value
    const account = serverAccount.value
    const store = mail.synced ? mail.currentStore() : null
    const want =
      current !== null &&
      current.mode === 'all' &&
      account !== null &&
      relaysHere.value &&
      store !== null &&
      !takingOver.value &&
      modeSwitch.value === null &&
      !refusedNow(account) &&
      caughtUp() &&
      // Refused for this number by the server (other_number): no more heartbeats until another number is linked.
      !(numberRefused.value !== null && numberRefused.value === (identity.value?.number ?? ''))
    if (!want) {
      stopHeartbeat()
      return
    }
    if (heartbeat?.accountId === account.id) {
      return
    }
    stopHeartbeat()
    let made: ServerChatBackend
    try {
      made = new ServerChatBackend({ api, store, accountId: account.id, deviceId: current.deviceId, importSince: Date.parse(current.importSince) })
    } catch (cause) {
      logRelayError(cause, 'prepare')
      return
    }
    const timer = setInterval(() => void beat(), HEARTBEAT_MS)
    heartbeat = { accountId: account.id, backend: made, stop: () => clearInterval(timer) }
    void beat()
  }

  function stopHeartbeat(): void {
    heartbeat?.stop()
    heartbeat = null
  }

  /** One heartbeat (`relay/status`): the bridge's state as the server keeps it. */
  async function beat(): Promise<void> {
    const current = heartbeat
    if (current === null) {
      return
    }
    const state = bridge.value
    try {
      await current.backend.reportStatus({
        bridge: state.process === 'owned' ? 'running' : 'stopped',
        link: serverLink(state),
        linkedAt: config.value?.linkedAt ?? null,
        loopbackOnly: state.loopbackOnly,
        address: knownNumber(identity.value),
      })
    } catch (cause) {
      console.error('Telling the server the WhatsApp relay is here failed', errorName(cause))
      if (cause instanceof ChatRelayStopped && heartbeat === current) {
        stopHeartbeat()
        if (cause instanceof ChatRelayOtherNumber) {
          refuseNumber()
        } else {
          refuse(current.accountId)
        }
      }
    }
  }

  // ---- What the user does ---------------------------------------------------------------------------------------

  async function run(task: WhatsAppTask, work: () => Promise<void>): Promise<boolean> {
    if (busy.value !== null) {
      return false
    }
    busy.value = task
    error.value = null
    notice.value = null
    askNumber.value = null
    try {
      const running = (async () => {
        // What the copy asked of the server state goes first; it does not start again while this runs.
        await serverWork?.catch(() => undefined)
        await work()
      })()
      runningTask = running.catch(() => undefined)
      await running
      return true
    } catch (cause) {
      error.value = failureText(cause)
      if (cause instanceof UnknownNumber) {
        askNumber.value = task
      }
      console.error(`WhatsApp: ${task} failed`, errorName(cause))
      return false
    } finally {
      busy.value = null
      // The state the action left is the copy's to settle now (a switch it marked, replies to carry).
      void refreshServerState()
    }
  }

  /**
   * A failure in plain words by its kind: a refusal of this store or of a chat action as it says itself, a failed
   * request to the server by what it means (never what the network layer wrote, such as "Failed to fetch"), a shell
   * rejection by its code.
   */
  function failureText(cause: unknown): string {
    if (cause instanceof WhatsAppProblem || cause instanceof ChatActionError || cause instanceof LocalChatError) {
      return cause.message
    }
    if (typeof cause === 'string') {
      return shellErrorText(cause)
    }
    if (chatApiFailure(cause) !== null || cause instanceof TypeError || (cause instanceof Error && SERVER_FAILURES.has(cause.name))) {
      return chatActionError(cause, 'change').message
    }
    return shellErrorText(cause)
  }

  /** Holds the relay while `work` changes the chats, then lets it start again. */
  async function holding<T>(work: () => Promise<T>): Promise<T> {
    held++
    try {
      return await work()
    } finally {
      held--
      ensureRelay()
    }
  }

  /**
   * Starts the bridge on this user's store. `link`: the connect dialog's "Show QR code" (also its "Try again", "Link
   * again" and "Show a new code"), after the user confirmed the risk there; it may show a QR code. Otherwise (Settings'
   * and the chat's "Try again"): only a store that holds a session starts, so no code appears unasked.
   */
  function start(options: { link?: boolean } = {}): Promise<boolean> {
    return run('start', async () => {
      const id = userId.value
      if (id === null) {
        throw new WhatsAppProblem('Sign in to Tresso first.')
      }
      if (options.link === true && !riskAccepted.value) {
        throw new WhatsAppProblem('Confirm the risk first.')
      }
      if (options.link !== true && config.value === null) {
        throw new WhatsAppProblem('Connect WhatsApp first.')
      }
      await startBridge(id, options.link !== true)
    })
  }

  /**
   * Connects: saves the config with a new device id and the import date (now less 30 days, kept from here on), then the
   * relay starts and brings the recent chats in. Chats left from an earlier connection go first. "Only this Mac" (the
   * default) keeps them in the copy; "All my devices" makes the server's account with this Mac as its relay first (the
   * switch steps of the class comment): when the server cannot be asked, nothing stays connected and the dialog says so.
   */
  function connect(where: WhatsAppMode = 'local', consent: RelayConsent = {}): Promise<boolean> {
    return run('connect', async () => {
      const id = userId.value
      if (!riskAccepted.value) {
        throw new WhatsAppProblem('Confirm the risk first.')
      }
      if (id === null || !linked.value || config.value !== null) {
        throw new WhatsAppProblem('Link WhatsApp to your phone first.')
      }
      const store = mail.currentStore()
      if (where === 'all' && store === null) {
        throw new WhatsAppProblem('Your mail on this Mac is still opening. Try again in a moment.')
      }
      if (where === 'all') {
        requireCopyConsent(consent)
        // Asked before anything is saved, so a refusal leaves nothing to undo.
        checkNumber(serverAccount.value, await linkedIdentity(), consent.number === true)
      }
      await holding(async () => {
        await stopping
        if (store !== null) {
          await removeLocalChats(store)
        }
        if (where === 'all' && store !== null) {
          await writeSwitch(store, { to: 'all', accountId: null, copy: consent.copy === true })
        }
        const now = Date.now()
        const next: WhatsAppConfig = {
          mode: where,
          deviceId: crypto.randomUUID(),
          deviceName: deviceName.value ?? FALLBACK_DEVICE,
          linkedAt: linkedHere.value,
          importSince: new Date(now - IMPORT_DAYS * DAY).toISOString(),
          includeGroups: true,
          notify: false,
          leftOut: [],
          moved: false,
        }
        resetImport()
        await saveConfig(id, next)
        if (where === 'all' && store !== null) {
          try {
            await stepsToAll(store, id, consent.number === true, consent.copy === true)
          } catch (cause) {
            if (modeSwitch.value?.to === 'all' && modeSwitch.value.accountId === null) {
              // The server took nothing: the connection is undone, so the dialog can be tried again as it was.
              await undoSwitchToAll(store)
            }
            throw cause
          }
        }
      })
    })
  }

  /**
   * Settings' "Where messages live", after the user confirmed: "All my devices" copies the chats to the Tresso server
   * (this Mac relays them; another Mac that did stops), "Only this Mac" removes them from the server and from every
   * other device and brings them in here again. The steps, and what a crash between them leaves, are in the class
   * comment. A switch the server did not take yet is undone when the request fails, and the error says why.
   */
  function switchMode(to: WhatsAppMode, consent: RelayConsent = {}): Promise<boolean> {
    return run('mode', async () => {
      const id = userId.value
      const current = config.value
      if (id === null || current === null || current.mode === to) {
        return
      }
      const store = mail.currentStore()
      if (store === null || !mail.synced) {
        throw new WhatsAppProblem('Your mail on this Mac is still opening. Try again in a moment.')
      }
      if (to === 'all') {
        requireCopyConsent(consent)
        if (consent.keepGroups === true && !current.includeGroups) {
          await updateConfig(id, (latest) => ({ ...latest, includeGroups: true }))
        }
      }
      await holding(async () => {
        await stopRelay()
        if (to === 'all') {
          try {
            await stepsToAll(store, id, consent.number === true, consent.copy === true)
          } catch (cause) {
            if (modeSwitch.value?.to === 'all' && modeSwitch.value.accountId === null) {
              // The server took nothing: still "Only this Mac", its waiting replies where they were, and its groups
              // setting as it was before "Keep group chats on instead" changed it for the switch.
              await undoSwitchToAll(store)
              if (config.value !== null && config.value.includeGroups !== current.includeGroups) {
                await updateConfig(id, (latest) => ({ ...latest, includeGroups: current.includeGroups }))
              }
            }
            throw cause
          }
          return
        }
        const accountId = serverAccount.value?.id ?? (await store.chatMeta(SERVER_ACCOUNT))
        if (accountId === null) {
          // No account on the server this Mac knows of: only the config changes.
          await updateConfig(id, (latest) => ({ ...latest, mode: 'local' }))
          await removeLocalChats(store)
          resetImport()
          return
        }
        try {
          await stepsToLocal(store, id, { to: 'local', accountId, removed: false, cleared: false })
        } catch (cause) {
          if (modeSwitch.value?.to === 'local' && !modeSwitch.value.removed) {
            // The account is still on the server: "All my devices" goes on as it was.
            await writeSwitch(store, null)
          }
          throw cause
        }
      })
    })
  }

  /**
   * "Use this Mac instead", on a Mac in "All my devices" that does not relay: makes this Mac the relay (PUT with its
   * device). The Mac that relayed stops at its next call or when the delta tells it. The relay here starts once the copy
   * shows the change; until then the device the copy names is not compared (the copy is behind). A claim this Mac kept
   * from an earlier time as the relay stays to be reported; the cursor starts again (the server takes a first import
   * again from a relay that takes over).
   */
  function useThisMac(consent: RelayConsent = {}): Promise<boolean> {
    return run('take-over', async () => {
      const current = config.value
      const store = mail.currentStore()
      if (current === null) {
        throw new WhatsAppProblem('Connect WhatsApp on this Mac first.')
      }
      if (current.mode !== 'all') {
        throw new WhatsAppProblem('Choose All my devices first.')
      }
      if (store === null || !mail.synced) {
        throw new WhatsAppProblem('Your mail on this Mac is still opening. Try again in a moment.')
      }
      if (!linked.value) {
        throw new WhatsAppProblem('Link WhatsApp on this Mac to your phone first: only a linked Mac can relay.')
      }
      requireCopyConsent(consent)
      const who = await linkedIdentity()
      checkNumber(serverAccount.value, who, consent.number === true)
      const expected = serverAccount.value?.id ?? null
      if (consent.keepGroups === true && !current.includeGroups) {
        // The user chose to keep group chats rather than have them removed from the server for every device.
        await updateConfig(userId.value ?? '', (latest) => ({ ...latest, includeGroups: true }))
      }
      await holding(async () => {
        await stopRelay()
        takingOver.value = true
        try {
          let account: SyncedChatAccount
          try {
            account = await putAccount(current, who, expected, consent.copy === true)
          } catch (cause) {
            // Not taken over: the groups setting goes back to what it was before "Keep group chats on instead".
            if (config.value !== null && config.value.includeGroups !== current.includeGroups) {
              await updateConfig(userId.value ?? '', (latest) => ({ ...latest, includeGroups: current.includeGroups }))
            }
            throw cause
          }
          refusedFor.value = null
          await store.setChatMeta(SERVER_ACCOUNT, account.id)
          await store.setChatMeta(serverCursorKey(account.id), null)
          await store.setChatMeta(serverHistoryKey(account.id), null)
          await store.setChatMeta(SERVER_ADOPTED, null)
          adopted.value = null
          resetImport()
          await mail.syncNow()
        } finally {
          takingOver.value = false
        }
      })
    })
  }

  /**
   * The connect dialog closed without connecting: a bridge started for it stops. When the phone linked already (the
   * connect itself did not go through), that link is undone: the shell logs the device out and removes the store, so no
   * device nobody uses stays on the phone; `notice` says so.
   */
  async function cancel(): Promise<boolean> {
    // A start still running finishes first, so the bridge it starts is stopped below too.
    while (busy.value !== null && runningTask !== null) {
      await runningTask
    }
    if (config.value !== null) {
      // Linking again was asked for and not finished, or a restart is planned: whatever runs or would run next may show
      // codes, which belong to the dialog. It is stopped, and started again as a resumed connection is (linked-only):
      // a store that holds a session connects again, one without stays stopped and not linked, with no code.
      const id = userId.value
      if (id !== null && ((bridge.value.process === 'owned' && bridge.value.link !== 'linked') || bridge.value.restarting === true)) {
        try {
          onBridge(await commands.stop())
          onBridge(await commands.start(id, true))
        } catch (cause) {
          console.error('Starting the WhatsApp bridge again failed', errorName(cause))
        }
      }
      resetFlowKeepingConnection()
      return true
    }
    const id = userId.value
    const linkedHere = bridge.value.link === 'linked'
    return run('cancel', async () => {
      if (linkedHere && id !== null) {
        const { unlinked } = await commands.disconnect(id)
        resetFlow()
        notice.value = unlinked ? LINK_UNDONE : `WhatsApp was not connected. ${STILL_LISTED}`
        return
      }
      if (bridgeStarted.value || bridge.value.process === 'owned') {
        onBridge(await commands.stop())
      }
      resetFlow()
    })
  }

  /** The connect flow ends, the connection stays. A question about an unknown number goes with its words (`error`). */
  function resetFlowKeepingConnection(): void {
    riskAccepted.value = false
    error.value = null
    askNumber.value = null
  }

  /**
   * Stops the relay (and waits for it), removes the chats Tresso copied, then the shell's disconnect: the device is
   * logged out on WhatsApp's side (the phone stops listing this Mac), the bridge stops, and the config and the bridge's
   * store go, so connecting again shows a new code. When WhatsApp cannot be reached the store goes all the same and
   * `notice` says how to remove Tresso on the phone. In "All my
   * devices" the server's account goes first, with its chats on every device (a claim this Mac kept is reported before);
   * when the server cannot be asked nothing changes here and the error says why.
   */
  function disconnect(): Promise<boolean> {
    return run('disconnect', async () => {
      const id = userId.value
      const store = mail.currentStore()
      const current = config.value
      if (id === null || current === null) {
        return
      }
      if (store === null) {
        throw new WhatsAppProblem('Your mail on this Mac is still opening. Try again in a moment.')
      }
      // No mark of the account that goes is tried again later.
      stopMarks()
      await holding(async () => {
        await stopRelay()
        const accountId = current.mode === 'all' ? (serverAccount.value?.id ?? (await store.chatMeta(SERVER_ACCOUNT))) : null
        if (accountId !== null) {
          stopHeartbeat()
          await settleClaim(store, accountId, current.deviceId)
          await removeConfirmed(id, accountId)
          await removeServerState(store, accountId)
        }
        await removeLocalChats(store)
        await writeCarried(store, [])
        await writeSwitch(store, null)
        const { unlinked } = await commands.disconnect(id)
        config.value = null
        resetFlow()
        resetImport()
        if (!unlinked) {
          notice.value = STILL_LISTED
        }
      })
    })
  }

  /** The server's account this Mac shows in "All my devices"; a problem while the copy has none yet. */
  function shownServerAccount(): SyncedChatAccount {
    const account = serverAccount.value
    if (account === null) {
      throw new WhatsAppProblem('Your WhatsApp chats are not on this Mac yet. Try again in a moment.')
    }
    return account
  }

  /**
   * Settings' "Chats to bring in". "Only this Mac": groups off removes the group chats copied; on reads the store again.
   * "All my devices": the server's account says it (groups off removes the group chats from the server and every device);
   * on reads the store again with live batches, the history of the group chats marked read as they come in.
   */
  function setIncludeGroups(include: boolean): Promise<boolean> {
    return run('groups', async () => {
      const id = userId.value
      const current = config.value
      if (id === null || current === null) {
        return
      }
      const store = relayStore ?? mail.currentStore()
      if (store === null) {
        throw new WhatsAppProblem('Your mail on this Mac is still opening. Try again in a moment.')
      }
      if (current.mode === 'all') {
        const account = shownServerAccount()
        if (include && !relaysHere.value) {
          // Only the Mac that relays reads its bridge's store again, which bringing groups back needs.
          throw new WhatsAppProblem(RELAY_ONLY)
        }
        await holding(async () => {
          await stopRelay()
          if (include) {
            // The re-read is marked first: a crash before the account says so re-reads with groups still off, which
            // stores nothing, and the switch can simply be set again.
            await resetServerCursor(store, account.id, { jid: null, at: resetMoment() })
          }
          const answered = await server(() => api.updateAccount(account.id, { includeGroups: include }))
          await store.putChatAccount(answered)
          serverAccount.value = answered
          await updateConfig(id, (latest) => ({ ...latest, includeGroups: include }))
          await readImportState(store, account.id)
          revision.value++
          void mail.syncNow()
        })
        return
      }
      // Groups off always removes what is copied (a removal an earlier attempt could not finish is done now). Groups on
      // while the config says so already does nothing, unless the copy holds no group chat: then an earlier attempt
      // saved the config but did not get to reset the cursor, and the older group messages are read again now.
      if (include && current.includeGroups && (await store.chats()).some(({ chat }) => chat.chatAccountId === LOCAL_CHAT_ACCOUNT && chat.kind === 'group')) {
        return
      }
      await holding(async () => {
        await stopRelay()
        await updateConfig(id, (latest) => ({ ...latest, includeGroups: include }))
        if (include) {
          await resetLocalCursor(store, resetMoment())
          await readImportState(store, null)
        } else {
          await removeLocalGroupChats(store)
        }
        await readChats(store, true)
        revision.value++
      })
    })
  }

  /**
   * Settings' "Notify me" (off by default): kept in the config and on the account row the chat screens read; in "All my
   * devices" on the server's account too (whether the phone gets a push, which names the chat only).
   */
  function setNotify(notify: boolean): Promise<boolean> {
    return run('notify', async () => {
      const id = userId.value
      const current = config.value
      if (id === null || current === null) {
        return
      }
      if (current.mode === 'all') {
        const account = shownServerAccount()
        const answered = await server(() => api.updateAccount(account.id, { notify }))
        await mail.currentStore()?.putChatAccount(answered)
        serverAccount.value = answered
      }
      await updateConfig(id, (latest) => ({ ...latest, notify }))
      await syncAccount()
    })
  }

  /**
   * For the chat screens: leave a chat out. "Only this Mac": the config first, then the relay's backend, then the copy.
   * "All my devices": the server's chat state (shown at once in the copy, which the relay reads it from, and put back
   * when the server refuses), then the config.
   */
  function leaveOut(jid: string): Promise<boolean> {
    return run('leave', async () => {
      const id = userId.value
      const current = config.value
      if (id === null || current === null) {
        return
      }
      if (current.mode === 'all') {
        const account = shownServerAccount()
        const chat = (await mail.currentStore()?.chatByJid(account.id, jid)) ?? null
        if (chat === null) {
          throw new WhatsAppProblem('This chat is not on this Mac.')
        }
        await serverActions.setState(chat.id, { leftOut: true })
        await updateConfig(id, (latest) => ({ ...latest, leftOut: [...new Set([...latest.leftOut, jid])] }))
        revision.value++
        return
      }
      await updateConfig(id, (latest) => ({ ...latest, leftOut: [...new Set([...latest.leftOut, jid])] }))
      await backend?.configure({ leftOut: config.value?.leftOut ?? current.leftOut })
      const store = mail.currentStore()
      if (store !== null) {
        await setLocalChatState(store, localChatId(jid), { leftOut: true })
      }
      revision.value++
    })
  }

  /**
   * Settings' "Take back in".
   * - "Only this Mac": the config first (the chat is no longer left out), then, with the relay stopped, the copy's row is
   *   marked in again and the relay reads the bridge's store from the start (resetLocalCursor), as a first import: the
   *   chat's messages, which the relay passed over while it was left out, come back read. Then it starts again.
   * - "All my devices": against the server a first-import batch may never follow a live one, so with the relay stopped
   *   the chat is taken in on the server with its history marked read through the moment of the reset (one chat state
   *   change), and the relay reads the store again from its first row with live batches (resetServerCursor): the rows
   *   it passed over arrive, the older ones read, and what came since unread.
   */
  function takeBackIn(jid: string): Promise<boolean> {
    return run('take-back', async () => {
      const id = userId.value
      const current = config.value
      if (id === null || current === null || (current.mode === 'local' && !current.leftOut.includes(jid))) {
        return
      }
      const store = relayStore ?? mail.currentStore()
      if (store === null) {
        throw new WhatsAppProblem('Your mail on this Mac is still opening. Try again in a moment.')
      }
      if (current.mode === 'all') {
        const account = shownServerAccount()
        if (!relaysHere.value) {
          throw new WhatsAppProblem(RELAY_ONLY)
        }
        await holding(async () => {
          await stopRelay()
          const at = resetMoment()
          // The re-read is marked first: a crash before the chat is taken in reads again while it is still left out,
          // which stores nothing of it, and Take back in can simply be pressed again.
          await resetServerCursor(store, account.id, { jid, at })
          const chat = await store.chatByJid(account.id, jid)
          if (chat !== null && chat.leftOut) {
            await serverActions.setState(chat.id, { leftOut: false, readThrough: new Date(at).toISOString() })
          }
          await updateConfig(id, (latest) => ({ ...latest, leftOut: latest.leftOut.filter((left) => left !== jid) }))
          await readImportState(store, account.id)
          revision.value++
        })
        return
      }
      await holding(async () => {
        await stopRelay()
        await updateConfig(id, (latest) => ({ ...latest, leftOut: latest.leftOut.filter((left) => left !== jid) }))
        try {
          await setLocalChatState(store, localChatId(jid), { leftOut: false })
        } catch (cause) {
          // A chat whose row is gone (groups were turned off meanwhile) is simply read again.
          if (!(cause instanceof LocalChatError && cause.code === 'no_chat')) {
            throw cause
          }
        }
        await resetLocalCursor(store, resetMoment())
        await readImportState(store, null)
        revision.value++
      })
    })
  }

  /**
   * The server confirmed who is signed in: every other user's WhatsApp config on this Mac goes, their stores stay
   * (called where the mail store removes other users' copies). The shell keeps the tokens but has no user
   * id it could check them against, so config load and save stay bound to the confirmed user here, in the web client.
   */
  async function keepOnly(id: string): Promise<void> {
    // The switch may not be known yet (init has not had its answer): the cleanup waits for it rather than being skipped.
    await whenChecked
    if (!available.value) {
      return
    }
    keepPendingRemovalOf(id)
    try {
      await commands.keepOnlyConfig(id)
    } catch (cause) {
      console.error("Removing other users' WhatsApp settings failed", errorName(cause))
    }
  }

  /** For the chat screens: a round now (a reply was queued), after the one under way. */
  async function pollNow(): Promise<void> {
    await relay?.pollNow()
  }

  /** Stops listening and the relay (tests, and a page that goes away). */
  async function dispose(): Promise<void> {
    scope.stop()
    stopMarks()
    takeUpRetry?.()
    takeUpRetry = null
    stopHeartbeat()
    cancelServerRetry()
    stopListening?.()
    stopListening = null
    stopSessionEnd?.()
    stopSessionEnd = null
    await stopRelay()
  }

  return {
    available,
    checked,
    deviceName,
    userId,
    config,
    configLoaded,
    bridge,
    bridgeStarted,
    identity,
    riskAccepted,
    linkedHere,
    importState,
    progress,
    stuckRefused,
    chatCount,
    lastMessageAt,
    relayRunning,
    relayFailing,
    relayPauseMs,
    busy,
    error,
    revision,
    liveFrom,
    senderNames,
    serverAccount,
    modeSwitch,
    carried,
    carryCounts,
    dismissCarryCounts,
    cancelCarried,
    serverRefused,
    takingOver,
    notice,
    mode,
    relaysHere,
    otherRelay,
    connected,
    linked,
    init,
    ready,
    start,
    connect,
    cancel,
    disconnect,
    setIncludeGroups,
    setNotify,
    leaveOut,
    takeBackIn,
    switchMode,
    useThisMac,
    stayLocal,
    adopted,
    groupsWouldGo,
    notCarried,
    switchFailing,
    askNumber,
    lookUpNames,
    keepOnly,
    pollNow,
    dispose,
  }
})

/**
 * What the server is told when the shell could not download a file (`whatsapp_download`): its own codes as the server's
 * reasons; null for an error of the shell itself (the relay tries again later).
 */
export function mediaRefusal(cause: unknown): ChatMediaError | null {
  switch (cause) {
    case 'not_found':
    case 'not_media':
      return 'not_found'
    case 'mismatch':
      return 'mismatch'
    case 'too_large':
      return 'too_large'
    case 'refused':
    case 'failed':
    case 'bridge_stopped':
    case 'no_store':
      return 'unavailable'
    default:
      return null
  }
}
