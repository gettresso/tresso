import { describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import ConnectSuccess from '../ConnectSuccess.vue'

type Props = InstanceType<typeof ConnectSuccess>['$props']

const BASE = {
  address: 'kim@gmail.com',
  providerName: 'Google',
  existing: false,
  status: 'active',
  statusDetail: null,
  lastSyncedAt: null,
  calendarStatus: 'unknown',
  calendarStatusDetail: null,
  calendarCount: 0,
  canAllowCalendars: true,
  calendarsRefused: false,
  calendarsRequested: true,
  nameError: null,
  error: null,
  calendarsInBrowser: false,
  busy: false,
  name: 'Kim Visser',
} satisfies Props

function render(overrides: Partial<Props> = {}): VueWrapper {
  return mount(ConnectSuccess, { props: { ...BASE, ...overrides } })
}

function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAll('button').find((candidate) => candidate.text().trim() === text)
  if (!found) throw new Error(`No button "${text}"`)
  return found
}

function calendarsText(wrapper: VueWrapper): string {
  return wrapper.findAll('.cf-panel-row')[1]!.get('[role="status"]').text()
}

describe('ConnectSuccess', () => {
  it('says the account is connected next to the success mark, with a heading the dialog can focus', () => {
    const wrapper = render()

    expect(wrapper.get('.cf-intro .cf-mark.ok').attributes('aria-hidden')).toBe('true')
    const heading = wrapper.get('h1#connect-title')
    expect(heading.text()).toBe("You're connected")
    expect(heading.attributes('tabindex')).toBe('-1')
    expect(wrapper.get('.cf-lead').text()).toBe('kim@gmail.com, Google')
  })

  it('says when the account was connected already', () => {
    const wrapper = render({ existing: true })

    expect(wrapper.get('h1').text()).toBe('Already connected')
    expect(wrapper.get('.cf-lead').text()).toBe('kim@gmail.com was already connected, so we signed it in again.')
  })

  it('draws the plain mail icon in the mail row for every account, never a brand mark', () => {
    for (const providerName of ['Google', 'Microsoft 365', 'IMAP']) {
      const wrapper = render({ providerName })
      const row = wrapper.findAll('.cf-panel-row')[0]!

      expect(row.find('.provider-mark').exists()).toBe(false)
      expect(row.get('svg.row-icon').attributes('aria-hidden')).toBe('true')
      expect(row.findAll('svg.row-icon path').map((path) => path.attributes('d'))).toEqual(['M3 6h18v12H3z', 'M3 7l9 6 9-6'])
    }
  })

  describe('the name on sent mail', () => {
    it('labels the field and says what people see', async () => {
      const wrapper = render()
      const input = wrapper.get('input#connect-name')

      expect(wrapper.get('label[for="connect-name"]').text()).toBe('Your name on sent mail')
      expect(input.attributes('aria-invalid')).toBeUndefined()
      expect(wrapper.get(`#${input.attributes('aria-describedby')}`).text()).toBe('People see: Kim Visser <kim@gmail.com>')
      expect(input.attributes('dir')).toBe('auto')

      await input.setValue('  Kim V. ')
      expect(wrapper.emitted('update:name')).toEqual([['  Kim V. ']])
    })

    it('lets a name in any script set its own direction', () => {
      const typed = render({ name: 'ليلى حداد' }).get('#connect-name-note span[dir="auto"]')

      expect(typed.text()).toBe('ليلى حداد')
    })

    it('saves when the field loses focus', async () => {
      const wrapper = render()

      await wrapper.get('input').trigger('blur')
      expect(wrapper.emitted('saveName')).toHaveLength(1)
    })

    it('shows a refused name under the field, tied to it', () => {
      const wrapper = render({ name: '', nameError: 'Enter the name people see.' })
      const input = wrapper.get('input')
      const note = wrapper.get(`#${input.attributes('aria-describedby')}`)

      expect(input.attributes('aria-invalid')).toBe('true')
      expect(note.text()).toBe('Enter the name people see.')
      expect(note.classes()).toContain('cf-error')
      expect(note.attributes('role')).toBe('alert')
      expect(wrapper.text()).not.toContain('People see:')
    })
  })

  describe('getting the mail', () => {
    it('shows the progress while the first sync runs, and full once it is done', async () => {
      const wrapper = render()
      const bar = wrapper.get('[role="progressbar"]')

      expect(bar.attributes('aria-label')).toBe('Getting your mail')
      expect(bar.attributes('aria-valuenow')).toBeUndefined()
      expect(wrapper.get('.cf-panel-row [role="status"]').text()).toBe('Newest mail first, so you can start reading right away.')

      await wrapper.setProps({ lastSyncedAt: '2026-11-30T10:00:00+00:00' })
      expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('100')
      expect(wrapper.get('.fill').classes()).toContain('full')
    })

    it('says politely, in one plain row, when Tresso could not sign in', async () => {
      const wrapper = render()
      const region = wrapper.get('.cf-panel-row [role="status"]')

      await wrapper.setProps({ status: 'auth_failed' })

      // The same live region as before, so the change is read once, politely.
      expect(wrapper.get('.cf-panel-row [role="status"]').element).toBe(region.element)
      expect(region.get('.cf-error').text()).toBe('Tresso could not sign in to this account.')
      expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    })

    it('puts the server words of a failed sync under the sentence', () => {
      const region = render({ status: 'error', statusDetail: 'IMAP server closed the connection.' }).get('.cf-panel-row [role="status"]')

      expect(region.get('.cf-error').text()).toBe('Syncing this account failed.')
      expect(region.get('.cf-technical').text()).toBe('IMAP server closed the connection.')
    })
  })

  describe('the calendars', () => {
    it('counts the calendars that arrived', () => {
      expect(calendarsText(render({ calendarStatus: 'active', calendarCount: 1 }))).toBe('1 calendar found. They show up in Calendar in a minute.')
      expect(calendarsText(render({ calendarStatus: 'active', calendarCount: 3 }))).toBe('3 calendars found. They show up in Calendar in a minute.')
      expect(calendarsText(render({ calendarStatus: 'active' }))).toBe('Looking for your calendars...')
      expect(calendarsText(render())).toBe('Looking for your calendars...')
    })

    it('offers to turn calendars on when they were switched off before signing in', async () => {
      const wrapper = render({ calendarsRequested: false })

      expect(calendarsText(wrapper)).toBe('Not synced. You can turn this on now or later in Settings.')
      await button(wrapper, 'Turn on').trigger('click')
      expect(wrapper.emitted('allowCalendars')).toHaveLength(1)
    })

    it('offers to allow calendar access when the provider refused it', async () => {
      const wrapper = render({ calendarStatus: 'not_granted', calendarsRefused: true })

      expect(calendarsText(wrapper)).toBe('Calendars were not allowed. You can allow them now or later in Settings.')
      const allow = button(wrapper, 'Allow calendar access')
      expect(allow.classes()).toEqual(expect.arrayContaining(['button', 'cf-small']))
      await allow.trigger('click')
      expect(wrapper.emitted('allowCalendars')).toHaveLength(1)
    })

    it('offers to turn them on when they are not granted but were not refused either', () => {
      const wrapper = render({ calendarStatus: 'not_granted' })

      expect(calendarsText(wrapper)).toBe('Not synced. You can turn this on now or later in Settings.')
      expect(button(wrapper, 'Turn on').exists()).toBe(true)
    })

    it('says when an account has no calendars to offer', () => {
      expect(calendarsText(render({ canAllowCalendars: false, calendarStatus: 'unsupported' }))).toBe('Not available for this account yet.')
      expect(calendarsText(render({ canAllowCalendars: false, calendarStatus: 'not_granted', calendarsRequested: false }))).toBe('Not available for this account yet.')
      expect(calendarsText(render({ calendarStatus: 'error', calendarStatusDetail: 'The calendar server did not answer.' }))).toBe('The calendar server did not answer.')
      expect(calendarsText(render({ calendarStatus: 'error' }))).toBe('Not available for this account yet.')
      expect(render({ canAllowCalendars: false, calendarStatus: 'unsupported' }).findAll('.cf-small')).toHaveLength(0)
    })

    it('sends the user to the browser once the provider page opened there, and keeps the button to open it again', async () => {
      const wrapper = render({ calendarStatus: 'not_granted', calendarsRefused: true, calendarsInBrowser: true })

      expect(calendarsText(wrapper)).toBe('Continue in your browser. The result shows under Settings, Accounts.')
      expect(wrapper.findAll('.cf-small')).toHaveLength(1)
      await button(wrapper, 'Allow calendar access').trigger('click')
      expect(wrapper.emitted('allowCalendars')).toHaveLength(1)

      const switchedOff = render({ calendarsRequested: false, calendarsInBrowser: true })
      expect(calendarsText(switchedOff)).toBe('Continue in your browser. The result shows under Settings, Accounts.')
      expect(button(switchedOff, 'Turn on').exists()).toBe(true)
    })

    it('says the calendars that arrived, also after the browser was opened', () => {
      const wrapper = render({ calendarStatus: 'active', calendarCount: 2, calendarsInBrowser: true })

      expect(calendarsText(wrapper)).toBe('2 calendars found. They show up in Calendar in a minute.')
      expect(wrapper.findAll('.cf-small')).toHaveLength(0)
    })

    it('keeps the button focusable but ignores a press while the dialog works', async () => {
      const wrapper = render({ calendarStatus: 'not_granted', calendarsRefused: true, busy: true })
      const allow = button(wrapper, 'Allow calendar access')

      expect(allow.attributes('disabled')).toBeUndefined()
      expect(allow.attributes('aria-disabled')).toBe('true')
      expect(allow.attributes('aria-busy')).toBe('true')
      await allow.trigger('click')
      expect(wrapper.emitted('allowCalendars')).toBeUndefined()
    })

    it('shows a failure to allow them as one danger row', () => {
      const row = render({ error: 'Google could not be reached. Try again in a moment.' }).get('.cf-danger-row')

      expect(row.attributes('role')).toBe('alert')
      expect(row.text()).toBe('Google could not be reached. Try again in a moment.')
    })
  })

  describe('the footer', () => {
    it('has one ink button, Done, and a quiet Add another account first', async () => {
      const wrapper = render({ calendarsRequested: false })
      const buttons = wrapper.findAll('.cf-footer button')

      expect(wrapper.findAll('.button-primary')).toHaveLength(1)
      expect(buttons.map((candidate) => candidate.text())).toEqual(['Add another account', 'Done'])
      expect(buttons[0]!.classes()).toContain('button-quiet')
      expect(buttons[1]!.classes()).toContain('button-primary')

      await buttons[0]!.trigger('click')
      await buttons[1]!.trigger('click')
      expect(wrapper.emitted('addAnother')).toHaveLength(1)
      expect(wrapper.emitted('done')).toHaveLength(1)
    })

    it('keeps Done focusable but ignores a press while the dialog works', async () => {
      const wrapper = render({ busy: true })
      const done = button(wrapper, 'Done')

      expect(done.attributes('disabled')).toBeUndefined()
      expect(done.attributes('aria-disabled')).toBe('true')
      await done.trigger('click')
      expect(wrapper.emitted('done')).toBeUndefined()
    })
  })
})
