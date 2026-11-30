import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import SettingsUpdatesView from '@/views/SettingsUpdatesView.vue'
import { useUpdatesStore } from '@/stores/updates'

const COULD_NOT_CHECK = 'Tresso could not check for updates. Check your connection and try again.'

function checkButton(view: VueWrapper) {
  return view.findAll('button').find((button) => button.text() === 'Check for updates')!
}

function rowButton(view: VueWrapper) {
  return view.find('[role="listitem"] .row-button')
}

/** The one polite status of the row: its title and its line. */
function status(view: VueWrapper): string {
  return view.get('[role="listitem"] .status').text()
}

/** The texts of the buttons drawn in ink: never more than one. */
function inkButtons(view: VueWrapper): string[] {
  return view.findAll('.button-primary').map((button) => button.text())
}

function release(version: string) {
  return { version } as never
}

describe('SettingsUpdatesView', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('has one heading, the version, and one ink button that checks', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.version = '6.0.162'
    const checkNow = vi.spyOn(updates, 'checkNow').mockResolvedValue()

    const view = mount(SettingsUpdatesView)

    expect(view.findAll('h2').map((heading) => heading.text())).toEqual(['Updates'])
    expect(view.text()).toContain('You have Tresso 6.0.162.')
    expect(view.findAll('.button-primary').map((button) => button.text())).toEqual(['Check for updates'])
    expect(view.get('[role="list"]').attributes('aria-label')).toBe('Update')
    expect(view.find('[role="listitem"] [role="status"]').exists()).toBe(true)
    expect(status(view)).toBe('Tresso checks for updates by itselfEvery few hours, and it asks before it installs one.')

    await checkButton(view).trigger('click')
    expect(checkNow).toHaveBeenCalledWith(true)
  })

  it('on a Mac opens the system update window, says only how often it checks, and has no install button', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'sparkle'
    updates.version = '0.3.0'
    const checkNow = vi.spyOn(updates, 'checkNow').mockResolvedValue()

    const view = mount(SettingsUpdatesView)
    await checkButton(view).trigger('click')

    expect(view.text()).toContain('You have Tresso 0.3.0.')
    expect(status(view)).toBe('Tresso checks for updates by itselfEvery few hours.')
    expect(view.text()).not.toContain('Sparkle')
    expect(rowButton(view).exists()).toBe(false)
    expect(checkNow).toHaveBeenCalledWith(true)
  })

  it('explains a build that does not update itself, with no button', () => {
    const view = mount(SettingsUpdatesView)

    expect(status(view)).toBe('This build does not update itselfInstall a release to get updates.')
    expect(view.find('button').exists()).toBe(false)
  })

  it('keeps the check button in place but refuses a second press while it checks', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    let finish: () => void = () => undefined
    const checkNow = vi.spyOn(updates, 'checkNow').mockImplementation(async () => {
      updates.phase = 'checking'
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      updates.phase = 'latest'
    })
    const view = mount(SettingsUpdatesView, { attachTo: document.body })

    const button = checkButton(view)
    ;(button.element as HTMLButtonElement).focus()
    await button.trigger('click')
    expect(status(view)).toBe('Checking…This takes a moment.')
    expect(view.find('.spinner').exists()).toBe(true)
    expect(button.attributes('aria-disabled')).toBe('true')
    expect(button.attributes('disabled')).toBeUndefined()
    expect(document.activeElement).toBe(button.element)

    await button.trigger('click')
    expect(checkNow).toHaveBeenCalledTimes(1)

    finish()
    await vi.waitFor(() => expect(status(view)).toBe('Tresso is up to dateIt checks again by itself every few hours.'))
    expect(checkButton(view).attributes('aria-disabled')).toBeUndefined()
    view.unmount()
  })

  it('offers a found release in the row as the ink button, with Check for updates quiet', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'available'
    updates.update = release('6.0.163')
    const install = vi.spyOn(updates, 'install').mockResolvedValue()

    const view = mount(SettingsUpdatesView)

    expect(status(view)).toBe('Tresso 6.0.163 is availableInstalling takes a moment and starts Tresso again.')
    expect(rowButton(view).text()).toBe('Install and relaunch')
    expect(inkButtons(view)).toEqual(['Install and relaunch'])
    expect(checkButton(view).classes()).toContain('button-quiet')
    // Centred beside the status, not in ListRow's action slot, which lines up with the top of a text column.
    expect(rowButton(view).element.parentElement!.classList.contains('body')).toBe(true)

    await rowButton(view).trigger('click')
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('does not install twice while the first press is still under way', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'ready'
    updates.update = release('6.0.163')
    let finish: () => void = () => undefined
    const install = vi.spyOn(updates, 'install').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const view = mount(SettingsUpdatesView)

    expect(status(view)).toBe('Tresso 6.0.163 is downloadedRestart Tresso to start it.')
    expect(rowButton(view).text()).toBe('Restart to update')
    await rowButton(view).trigger('click')
    expect(rowButton(view).attributes('aria-disabled')).toBe('true')
    expect(checkButton(view).attributes('aria-disabled')).toBe('true')
    await rowButton(view).trigger('click')
    expect(install).toHaveBeenCalledTimes(1)

    finish()
    await vi.waitFor(() => expect(rowButton(view).attributes('aria-disabled')).toBeUndefined())
  })

  it('shows the download progress with both buttons off', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'downloading'
    updates.update = release('6.0.163')
    updates.progress = 0.42
    const install = vi.spyOn(updates, 'install').mockResolvedValue()
    const checkNow = vi.spyOn(updates, 'checkNow').mockResolvedValue()

    const view = mount(SettingsUpdatesView)

    expect(status(view)).toBe('Tresso 6.0.163 is availableIt is being downloaded and installed.')
    const bar = view.get('[role="progressbar"]')
    expect(bar.attributes('aria-valuenow')).toBe('42')
    expect(bar.find('[role="status"]').exists()).toBe(false)
    expect(rowButton(view).attributes('aria-disabled')).toBe('true')
    expect(checkButton(view).attributes('aria-disabled')).toBe('true')
    await rowButton(view).trigger('click')
    await checkButton(view).trigger('click')
    expect(install).not.toHaveBeenCalled()
    expect(checkNow).not.toHaveBeenCalled()

    updates.progress = null
    await nextTick()
    expect(view.get('[role="progressbar"]').attributes('aria-valuenow')).toBeUndefined()
  })

  it.each([
    ['sending', 'Tresso restarts once your message is on its way.'],
    ['deleting', 'Tresso restarts once the draft is deleted.'],
    ['files', 'Tresso restarts once your files are attached.'],
  ] as const)('waits to restart while %s, and nothing on the page can restart it', async (waitingFor, line) => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'waiting'
    updates.waitingFor = waitingFor
    updates.update = release('6.0.163')
    const install = vi.spyOn(updates, 'install').mockResolvedValue()
    const checkNow = vi.spyOn(updates, 'checkNow').mockResolvedValue()

    const view = mount(SettingsUpdatesView)

    expect(status(view)).toBe(`The update is ready${line}`)
    expect(rowButton(view).attributes('aria-disabled')).toBe('true')
    await rowButton(view).trigger('click')
    await checkButton(view).trigger('click')
    expect(install).not.toHaveBeenCalled()
    expect(checkNow).not.toHaveBeenCalled()
  })

  it('says on a Mac too that the restart waits for a message', () => {
    const updates = useUpdatesStore()
    updates.channel = 'sparkle'
    updates.phase = 'waiting'
    updates.waitingFor = 'sending'

    const view = mount(SettingsUpdatesView)

    expect(status(view)).toBe('The update is readyTresso restarts once your message is on its way.')
    expect(rowButton(view).exists()).toBe(false)
    expect(checkButton(view).attributes('aria-disabled')).toBe('true')
  })

  it('shows a failed check as one red attention row with the board sentence', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    vi.spyOn(updates, 'checkNow').mockImplementation(async () => {
      updates.phase = 'failed'
      updates.error = 'Checking for updates failed: offline'
      updates.errorKind = 'check'
    })
    const view = mount(SettingsUpdatesView)

    await checkButton(view).trigger('click')
    await nextTick()

    const rows = view.findAll('.attention')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.classes()).toContain('danger')
    expect(rows[0]!.attributes('role')).toBe('status')
    expect(rows[0]!.text()).toBe(COULD_NOT_CHECK)
    expect(status(view)).toBe('Tresso checks for updates by itselfEvery few hours, and it asks before it installs one.')
  })

  it('keeps a release on offer when a later check fails', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'available'
    updates.update = release('6.0.163')
    vi.spyOn(updates, 'checkNow').mockImplementation(async () => {
      updates.error = 'Checking for updates failed: offline'
      updates.errorKind = 'check'
    })
    const view = mount(SettingsUpdatesView)

    await checkButton(view).trigger('click')
    await nextTick()

    expect(view.get('.attention').text()).toBe(COULD_NOT_CHECK)
    expect(rowButton(view).text()).toBe('Install and relaunch')
  })

  it('says what else went wrong in its own words, and offers the release again after a failed download', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'failed'
    updates.update = release('6.0.163')
    updates.error = 'Downloading Tresso 6.0.163 failed: disk full'
    updates.errorKind = 'download'
    const install = vi.spyOn(updates, 'install').mockResolvedValue()

    const view = mount(SettingsUpdatesView)

    expect(view.get('.attention').text()).toBe('Downloading Tresso 6.0.163 failed: disk full')
    expect(status(view)).toBe('Tresso 6.0.163 is availableInstalling takes a moment and starts Tresso again.')
    await rowButton(view).trigger('click')
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('shows on a Mac why the restart for an update was held', () => {
    const updates = useUpdatesStore()
    updates.channel = 'sparkle'
    updates.error = 'The draft could not be saved, so Tresso did not restart for the update: saving it is taking too long'
    updates.errorKind = 'save'

    const view = mount(SettingsUpdatesView)

    expect(view.get('.attention').text()).toBe(updates.error)
  })

  it('does not call an error of another kind "could not check", even with no release on offer', () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'failed'
    updates.error = 'The draft could not be saved, so Tresso did not reload: disk full'
    updates.errorKind = 'reload'

    const view = mount(SettingsUpdatesView)

    expect(view.get('.attention').text()).toBe('The draft could not be saved, so Tresso did not reload: disk full')
    expect(view.text()).not.toContain(COULD_NOT_CHECK)
  })

  it.each([
    ['check', 'Checking for updates failed: offline', COULD_NOT_CHECK],
    ['download', 'Downloading Tresso 6.0.163 failed: disk full', 'Downloading Tresso 6.0.163 failed: disk full'],
    ['install', 'Installing Tresso 6.0.163 failed: access denied', 'Installing Tresso 6.0.163 failed: access denied'],
    ['save', 'The draft could not be saved, so Tresso did not restart: disk full', 'The draft could not be saved, so Tresso did not restart: disk full'],
    ['reload', 'The draft could not be saved, so Tresso did not reload: disk full', 'The draft could not be saved, so Tresso did not reload: disk full'],
  ] as const)('shows an error of kind %s as one red row', (kind, error, shown) => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'available'
    updates.update = release('6.0.163')
    updates.error = error
    updates.errorKind = kind

    const view = mount(SettingsUpdatesView)

    expect(view.findAll('.attention').map((row) => row.text())).toEqual([shown])
  })

  it('says it is installing, with both buttons off', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'installing'
    updates.update = release('6.0.163')
    const install = vi.spyOn(updates, 'install').mockResolvedValue()

    const view = mount(SettingsUpdatesView)

    expect(status(view)).toBe('Tresso 6.0.163 is availableIt is being downloaded and installed.')
    expect(rowButton(view).text()).toBe('Restart to update')
    expect(rowButton(view).attributes('aria-disabled')).toBe('true')
    expect(checkButton(view).attributes('aria-disabled')).toBe('true')
    expect(inkButtons(view)).toEqual(['Restart to update'])
    await rowButton(view).trigger('click')
    expect(install).not.toHaveBeenCalled()
  })

  it('says an update is installed when only the restart into it failed, with no busy line, dead button or red row', () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'installing'
    updates.update = release('6.0.163')
    updates.installed = '6.0.163'
    updates.error = 'Tresso 6.0.163 is installed. Quit and open Tresso to start it (no permission).'
    updates.errorKind = 'restart'

    const view = mount(SettingsUpdatesView)

    expect(status(view)).toBe('Tresso 6.0.163 is installedQuit and open Tresso to start it.')
    expect(view.find('button').exists()).toBe(false)
    expect(view.find('.attention').exists()).toBe(false)
    expect(view.find('[role="progressbar"]').exists()).toBe(false)
  })

  it.each([
    ['idle', false, 'Check for updates'],
    ['checking', false, 'Check for updates'],
    ['latest', false, 'Check for updates'],
    ['available', true, 'Install and relaunch'],
    ['failed', true, 'Install and relaunch'],
    ['downloading', true, 'Install and relaunch'],
    ['ready', true, 'Restart to update'],
    ['waiting', true, 'Restart to update'],
    ['installing', true, 'Restart to update'],
    ['waiting', false, 'Check for updates'],
  ] as const)('in phase %s (a release on offer: %s) draws only %s in ink', (phase, offered, ink) => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = phase
    updates.update = offered ? release('6.0.163') : null

    const view = mount(SettingsUpdatesView)

    expect(inkButtons(view)).toEqual([ink])
    expect(checkButton(view).classes()).toContain(ink === 'Check for updates' ? 'button-primary' : 'button-quiet')
  })

  it('keeps Check for updates in ink on a Mac', () => {
    const updates = useUpdatesStore()
    updates.channel = 'sparkle'

    const view = mount(SettingsUpdatesView)

    expect(inkButtons(view)).toEqual(['Check for updates'])
  })

  it('keeps the ink on the button just pressed while what it started is under way', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'available'
    updates.update = release('6.0.163')
    vi.spyOn(updates, 'install').mockImplementation(async () => {
      updates.phase = 'downloading'
    })
    const view = mount(SettingsUpdatesView)

    await rowButton(view).trigger('click')
    await nextTick()

    expect(inkButtons(view)).toEqual(['Install and relaunch'])
    expect(rowButton(view).attributes('aria-disabled')).toBe('true')
    expect(checkButton(view).classes()).toContain('button-quiet')
  })

  it('moves focus to the heading when the installed state takes away the button that had it', async () => {
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'installing'
    updates.update = release('6.0.163')
    const view = mount(SettingsUpdatesView, { attachTo: document.body })
    ;(rowButton(view).element as HTMLButtonElement).focus()

    updates.installed = '6.0.163'
    updates.error = 'Tresso 6.0.163 is installed. Quit and open Tresso to start it (no permission).'
    updates.errorKind = 'restart'
    await vi.waitFor(() => expect(document.activeElement).toBe(view.get('h2').element))

    expect(view.get('h2').attributes('tabindex')).toBe('-1')
    expect(view.find('button').exists()).toBe(false)
    view.unmount()
  })

  it('leaves focus alone when it was elsewhere as the installed state appears', async () => {
    const outside = document.createElement('button')
    document.body.append(outside)
    const updates = useUpdatesStore()
    updates.channel = 'tauri'
    updates.phase = 'installing'
    updates.update = release('6.0.163')
    const view = mount(SettingsUpdatesView, { attachTo: document.body })
    outside.focus()

    updates.installed = '6.0.163'
    await nextTick()
    await nextTick()

    expect(document.activeElement).toBe(outside)
    view.unmount()
    outside.remove()
  })
})
