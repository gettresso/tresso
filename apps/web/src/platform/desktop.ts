import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link'
import { openUrl } from '@tauri-apps/plugin-opener'
import { markHandled, wasHandled } from '@/platform/handledLinks'

/**
 * The bridge to the Tauri desktop shell (`apps/desktop`). The web client runs unchanged inside it; only sign-in and
 * token storage go through the shell: the system browser signs in, a `tresso://` link brings the result back, and the
 * tokens live in the OS keychain.
 */
export const isDesktop = isTauri()

/**
 * The keychain commands run off the shell's main thread, so two of them could pass each other: a save and the
 * sign-out's clear right after it would leave the tokens behind. Each one waits for the one asked for before it.
 */
let keychainQueue: Promise<unknown> = Promise.resolve()

function inOrder<T>(command: () => Promise<T>): Promise<T> {
  const result = keychainQueue.then(command, command)
  keychainQueue = result.catch(() => undefined)
  return result
}

export function loadKeychainTokens(): Promise<string | null> {
  return inOrder(() => invoke<string | null>('load_tokens'))
}

export function saveKeychainTokens(tokens: string): Promise<void> {
  return inOrder(() => invoke('save_tokens', { tokens }))
}

export function clearKeychainTokens(): Promise<void> {
  return inOrder(() => invoke('clear_tokens'))
}

/**
 * Brings the app's window to the front, also when it was closed (on macOS that only hides it) or minimized. Done by the
 * shell: the window itself may not show itself again, and a hidden one does nothing on unminimize.
 */
export function showMainWindow(): Promise<void> {
  return invoke('show_main_window_command')
}

export function openInBrowser(url: string): Promise<void> {
  return openUrl(url)
}

/**
 * Calls `handle` with every link the app is opened with: the one that started it, if any, and each one after. The
 * link that started the app is handled once per window, not again after the window reloads.
 */
export async function onDeepLinks(handle: (url: string) => void): Promise<void> {
  const handleAndRemember = (url: string) => {
    markHandled(url)
    handle(url)
  }
  for (const url of (await getCurrent()) ?? []) {
    if (!wasHandled(url)) {
      handleAndRemember(url)
    }
  }
  await onOpenUrl((urls) => urls.forEach(handleAndRemember))
}

/** Sent by the shell, with the question's id, before the app quits (apps/desktop/src-tauri/src/quit.rs). */
export const UNSAVED_CHANGES_QUESTION = 'tresso://unsaved-changes-question'

/**
 * Answers the shell's question before the app quits: whether a page holds changes that are not saved, or is saving
 * them (`unsaved`, read when the shell asks). With them, the shell asks the user; without, it quits. Until this page
 * says it listens, and again while a page loads, the shell quits without asking, since nobody would answer.
 */
export async function answerUnsavedChangesQuestions(unsaved: () => boolean): Promise<() => void> {
  const unlisten = await listen<number>(UNSAVED_CHANGES_QUESTION, (event) => {
    invoke('unsaved_changes_answer', { id: event.payload, unsaved: unsaved() }).catch((error: unknown) =>
      console.error('Telling the app about unsaved changes before it quits failed', error),
    )
  })
  try {
    await invoke('unsaved_changes_listening')
  } catch (error) {
    unlisten()
    throw error
  }
  return unlisten
}

/**
 * Opens Cursor's prompt to add this server (Settings, Apps, AI assistants). The shell checks the endpoint and builds
 * the install link itself (mcp_install.rs): the page cannot make it open any other link.
 */
export function openCursorInstall(endpoint: string): Promise<void> {
  return invoke('open_cursor_install', { endpoint })
}
