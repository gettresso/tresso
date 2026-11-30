import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ServerSettings } from '@tresso/core'
import ServerFields from '../ServerFields.vue'
import source from '../ServerFields.vue?raw'

function mountFields(settings: ServerSettings) {
  const updates: ServerSettings[] = []
  const wrapper = mount(ServerFields, {
    props: { protocol: 'smtp', title: 'Outgoing mail', modelValue: settings, 'onUpdate:modelValue': (value: ServerSettings) => updates.push(value) },
  })
  return { wrapper, updates }
}

describe('ServerFields', () => {
  it('moves a usual port along with the security mode', async () => {
    const { wrapper, updates } = mountFields({ host: 'smtp.example.test', port: 465, security: 'tls' })

    await wrapper.get('select').setValue('starttls')

    expect(updates[updates.length - 1]).toEqual({ host: 'smtp.example.test', port: 587, security: 'starttls' })
  })

  it('keeps a custom port', async () => {
    const { wrapper, updates } = mountFields({ host: 'smtp.example.test', port: 2525, security: 'tls' })

    await wrapper.get('select').setValue('starttls')

    expect(updates[updates.length - 1]?.port).toBe(2525)
  })

  it('shows validation messages next to the field', () => {
    const wrapper = mount(ServerFields, {
      props: { protocol: 'imap', title: 'Incoming mail', modelValue: { host: '10.0.0.1', port: 993, security: 'tls' }, errors: { host: 'This server is on a private network.' } },
    })

    expect(wrapper.get('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.text()).toContain('This server is on a private network.')
  })

  it('names the protocol in the title and offers no unencrypted connection unless the server allows one', () => {
    const wrapper = mount(ServerFields, { props: { protocol: 'imap', title: 'Incoming mail', modelValue: { host: 'imap.example.test', port: 993, security: 'tls' } } })

    expect(wrapper.get('legend').text()).toBe('Incoming mail (IMAP)')
    expect(wrapper.findAll('option').map((option) => option.attributes('value'))).toEqual(['tls', 'starttls'])

    const local = mount(ServerFields, { props: { protocol: 'imap', title: 'Incoming mail', allowUnencrypted: true, modelValue: { host: 'greenmail', port: 3143, security: 'tls' } } })
    expect(local.findAll('option').map((option) => option.attributes('value'))).toEqual(['tls', 'starttls', 'none'])
  })

  it('still shows an unencrypted connection a server has', () => {
    const wrapper = mount(ServerFields, { props: { protocol: 'smtp', title: 'Outgoing mail', modelValue: { host: 'greenmail', port: 3025, security: 'none' } } })

    expect((wrapper.get('select').element as HTMLSelectElement).value).toBe('none')
  })

  it('marks the server that failed and says how', () => {
    const wrapper = mount(ServerFields, {
      props: { protocol: 'imap', title: 'Incoming mail', modelValue: { host: 'imap.example.test', port: 993, security: 'tls' }, failed: true, status: { label: 'No answer', tone: 'danger' } },
    })

    expect(wrapper.get('legend .status').text()).toBe('No answer')
    expect(wrapper.findAll('input').map((input) => input.attributes('aria-invalid'))).toEqual(['true', 'true'])
  })

  describe('errors linked to their fields', () => {
    const errors = { host: 'Enter the server name.', port: 'Use a number from 1 to 65535.', security: 'Choose how to connect.' }

    for (const compact of [false, true]) {
      it(`ties each of the three messages to its own field${compact ? ' in the compact row' : ''}`, () => {
        const wrapper = mount(ServerFields, {
          props: { protocol: 'smtp', title: 'Outgoing mail', modelValue: { host: '', port: 0, security: 'tls' }, errors, compact },
        })

        const fields = { host: wrapper.get('.host input'), port: wrapper.get('.port input'), security: wrapper.get('.security select') }
        for (const [name, field] of Object.entries(fields)) {
          expect(field.attributes('aria-invalid')).toBe('true')
          const describedBy = field.attributes('aria-describedby')
          expect(describedBy).toBeTruthy()
          const message = wrapper.get(`[id="${describedBy}"]`)
          expect(message.text()).toBe(errors[name as keyof typeof errors])
          expect(message.attributes('role')).toBe('alert')
        }
        // Every id is its own.
        const ids = Object.values(fields).map((field) => field.attributes('aria-describedby'))
        expect(new Set(ids).size).toBe(3)
      })

      it(`leaves a field without a message undescribed and valid${compact ? ' in the compact row' : ''}`, () => {
        const wrapper = mount(ServerFields, {
          props: { protocol: 'imap', title: 'Incoming mail', modelValue: { host: 'imap.example.test', port: 0, security: 'tls' }, errors: { port: 'Use a number from 1 to 65535.' }, compact },
        })

        expect(wrapper.get('.host input').attributes('aria-describedby')).toBeUndefined()
        expect(wrapper.get('.host input').attributes('aria-invalid')).toBeUndefined()
        expect(wrapper.get('.security select').attributes('aria-describedby')).toBeUndefined()
        expect(wrapper.get('.security select').attributes('aria-invalid')).toBeUndefined()
        expect(wrapper.get('.port input').attributes('aria-invalid')).toBe('true')
        expect(wrapper.findAll('.error')).toHaveLength(1)
      })

      it(`names every field by its own visible label${compact ? ' in the compact row' : ''}`, () => {
        const wrapper = mount(ServerFields, {
          props: { protocol: 'imap', title: 'Incoming mail', modelValue: { host: 'imap.example.test', port: 993, security: 'tls' }, compact },
        })

        const labels = wrapper.findAll('label')
        expect(labels.map((label) => label.find('.field-label').text())).toEqual(['Server', 'Port', 'Security'])
        // Each label wraps exactly its own control, so the control takes the label's text as its name.
        expect(labels.map((label) => label.findAll('input, select').map((control) => control.element.tagName))).toEqual([['INPUT'], ['INPUT'], ['SELECT']])
      })
    }
  })

  it('keeps the messages inside their labels by default', () => {
    const wrapper = mount(ServerFields, {
      props: { protocol: 'smtp', title: 'Outgoing mail', modelValue: { host: '', port: 0, security: 'tls' }, errors: { host: 'Enter the server name.', port: 'Use a number from 1 to 65535.' } },
    })

    expect(wrapper.get('.server').classes()).not.toContain('compact')
    expect(wrapper.find('.messages').exists()).toBe(false)
    expect(wrapper.get('.host .error').text()).toBe('Enter the server name.')
    expect(wrapper.get('.port .error').text()).toBe('Use a number from 1 to 65535.')
  })

  it('puts the messages under the whole compact row, in the order of the fields', () => {
    const wrapper = mount(ServerFields, {
      props: {
        protocol: 'smtp',
        title: 'Outgoing mail',
        modelValue: { host: '', port: 0, security: 'tls' },
        errors: { security: 'Choose how to connect.', host: 'Enter the server name.', port: 'Use a number from 1 to 65535.' },
        compact: true,
      },
    })

    expect(wrapper.get('.server').classes()).toContain('compact')
    expect(wrapper.find('label .error').exists()).toBe(false)
    const messages = wrapper.get('.row + .messages')
    expect(messages.findAll('.error').map((message) => message.text())).toEqual(['Enter the server name.', 'Use a number from 1 to 65535.', 'Choose how to connect.'])
  })

  it('draws no message block in the compact row when nothing is wrong', () => {
    const wrapper = mount(ServerFields, { props: { protocol: 'imap', title: 'Incoming mail', modelValue: { host: 'imap.example.test', port: 993, security: 'tls' }, compact: true } })

    expect(wrapper.find('.messages').exists()).toBe(false)
  })

  it('still shows the status next to the title in the compact row', () => {
    const wrapper = mount(ServerFields, {
      props: { protocol: 'imap', title: 'Incoming mail', modelValue: { host: 'imap.example.test', port: 993, security: 'tls' }, failed: true, status: { label: 'No answer', tone: 'danger' }, compact: true },
    })

    expect(wrapper.get('legend .status').text()).toBe('No answer')
    expect(wrapper.findAll('input').map((input) => input.attributes('aria-invalid'))).toEqual(['true', 'true'])
  })

  it('lays the compact row out on a grid of its own, measured against its container, never with display: contents', () => {
    const css = source.slice(source.indexOf('<style'))

    // The default row as before.
    expect(css).toMatch(/\n\.row \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\) 96px 168px;\s*gap: 12px;/)
    // Compact: server flexible, port 84, security 128, as the ConnectFlow board draws the manual step.
    expect(css).toMatch(/\.server\.compact \{\s*container: server-fields \/ inline-size;/)
    expect(css).toMatch(/\.compact \.row \{\s*grid-template-columns: minmax\(0, 1fr\) 84px 128px;\s*gap: 8px;/)
    // Stacked as today below a phone-width container.
    expect(css).toMatch(/@container server-fields \(max-width: 420px\) \{\s*\.compact \.row \{\s*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);\s*\}\s*\.compact \.host \{\s*grid-column: 1 \/ -1;/)
    expect(css).not.toMatch(/display: contents/)
  })
})
