import { beforeEach, describe, expect, it, vi } from 'vitest'

const shell = vi.hoisted(() => ({
  calls: [] as string[],
  answers: [] as { resolve: (value: unknown) => void; reject: (error: Error) => void }[],
  current: null as string[] | null,
  listener: null as ((urls: string[]) => void) | null,
  /** The page's listeners for the shell's events, by event name. */
  events: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: (command: string, args?: Record<string, unknown>) => {
    shell.calls.push(args === undefined ? command : typeof args.tokens === 'string' ? `${command} ${args.tokens}` : `${command} ${JSON.stringify(args)}`)
    return new Promise((resolve, reject) => shell.answers.push({ resolve, reject }))
  },
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
    shell.events.set(event, handler)
    return () => shell.events.delete(event)
  },
}))

vi.mock('@tauri-apps/plugin-deep-link', () => ({
  getCurrent: async () => shell.current,
  onOpenUrl: async (listener: (urls: string[]) => void) => {
    shell.listener = listener
  },
}))

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: async () => undefined }))

/** A fresh module, as a new page load has. */
async function desktop() {
  vi.resetModules()
  return import('../desktop')
}

describe('desktop shell bridge', () => {
  beforeEach(() => {
    shell.calls = []
    shell.answers = []
    shell.current = null
    shell.listener = null
    shell.events.clear()
    sessionStorage.clear()
  })

  it('runs the keychain commands one after another, in the order they were asked for', async () => {
    const { clearKeychainTokens, saveKeychainTokens } = await desktop()

    const saved = saveKeychainTokens('{"accessToken":"a"}')
    const cleared = clearKeychainTokens()
    await vi.waitFor(() => expect(shell.calls).toEqual(['save_tokens {"accessToken":"a"}']))

    shell.answers[0]!.reject(new Error('User canceled the operation.'))
    await expect(saved).rejects.toThrow('User canceled the operation.')
    await vi.waitFor(() => expect(shell.calls).toEqual(['save_tokens {"accessToken":"a"}', 'clear_tokens']))
    shell.answers[1]!.resolve(undefined)
    await expect(cleared).resolves.toBeUndefined()
  })

  it('handles the link the app was started with once, not again after the window reloads', async () => {
    shell.current = ['tresso://auth/callback?code=c&state=s']
    const handled: string[] = []

    await (await desktop()).onDeepLinks((url) => handled.push(url))
    await (await desktop()).onDeepLinks((url) => handled.push(url))

    expect(handled).toEqual(['tresso://auth/callback?code=c&state=s'])
  })

  it('handles every link that arrives while the app runs, also one it saw before', async () => {
    const handled: string[] = []
    await (await desktop()).onDeepLinks((url) => handled.push(url))

    shell.listener!(['tresso://auth/callback?code=c&state=s'])
    shell.listener!(['tresso://auth/callback?code=c&state=s'])

    expect(handled).toEqual(['tresso://auth/callback?code=c&state=s', 'tresso://auth/callback?code=c&state=s'])
  })

  it('does not handle a link again after a reload once it arrived while the app ran', async () => {
    const handled: string[] = []
    await (await desktop()).onDeepLinks((url) => handled.push(url))
    shell.listener!(['tresso://auth/callback?code=c&state=s'])

    shell.current = ['tresso://auth/callback?code=c&state=s']
    await (await desktop()).onDeepLinks((url) => handled.push(url))

    expect(handled).toEqual(['tresso://auth/callback?code=c&state=s'])
  })

  it('tells the shell, before it quits, whether a page holds unsaved changes, read when it asks', async () => {
    const { answerUnsavedChangesQuestions, UNSAVED_CHANGES_QUESTION } = await desktop()
    let unsaved = false
    const answering = answerUnsavedChangesQuestions(() => unsaved)
    // It says it listens only once it does: a question before that would go unanswered.
    await vi.waitFor(() => expect(shell.calls).toEqual(['unsaved_changes_listening']))
    expect(shell.events.has(UNSAVED_CHANGES_QUESTION)).toBe(true)
    shell.answers[0]!.resolve(undefined)
    await answering

    unsaved = true
    shell.events.get(UNSAVED_CHANGES_QUESTION)!({ payload: 7 })
    unsaved = false
    shell.events.get(UNSAVED_CHANGES_QUESTION)!({ payload: 8 })

    expect(shell.calls.slice(1)).toEqual(['unsaved_changes_answer {"id":7,"unsaved":true}', 'unsaved_changes_answer {"id":8,"unsaved":false}'])
  })

  it('stops listening when the shell cannot be told that the page answers', async () => {
    const { answerUnsavedChangesQuestions, UNSAVED_CHANGES_QUESTION } = await desktop()
    const answering = answerUnsavedChangesQuestions(() => true)
    await vi.waitFor(() => expect(shell.answers).toHaveLength(1))
    shell.answers[0]!.reject(new Error('not allowed'))

    await expect(answering).rejects.toThrow('not allowed')
    expect(shell.events.has(UNSAVED_CHANGES_QUESTION)).toBe(false)
  })
})
