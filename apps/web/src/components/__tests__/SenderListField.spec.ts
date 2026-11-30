import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { compileStyle, parse } from 'vue/compiler-sfc'
import SenderListField from '@/components/SenderListField.vue'
import source from '@/components/SenderListField.vue?raw'

let view: VueWrapper | null = null

afterEach(() => {
  view?.unmount()
  view = null
  document.body.innerHTML = ''
})

function mountField(props: { modelValue?: string[]; locked?: boolean; lockedDescribedBy?: string } = {}): VueWrapper {
  view = mount(SenderListField, {
    props: {
      id: 'senders',
      modelValue: ['@supplier.example'],
      describedBy: 'senders-help',
      ...props,
      'onUpdate:modelValue': (value: string[]) => view?.setProps({ modelValue: value }),
    },
    attachTo: document.body,
  })
  return view
}

function input(field: VueWrapper): HTMLInputElement {
  return field.get('input').element as HTMLInputElement
}

function chips(field: VueWrapper): string[] {
  return field.findAll('.chip').map((chip) => chip.text())
}

function key(field: VueWrapper, name: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
  input(field).dispatchEvent(event)
  return event
}

function dispatch(field: VueWrapper, type: 'paste' | 'drop'): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  input(field).dispatchEvent(event)
  return event
}

describe('SenderListField', () => {
  describe('unlocked', () => {
    it('adds what was typed on Enter, without sending a form, and on a comma', async () => {
      const field = mountField()

      await field.get('input').setValue('Anna@Else.example')
      const enter = key(field, 'Enter')
      await field.vm.$nextTick()
      expect(enter.defaultPrevented).toBe(true)
      expect(chips(field)).toEqual(['@supplier.example', 'anna@else.example'])
      expect(input(field).value).toBe('')

      await field.get('input').setValue('@partner.example')
      const comma = key(field, ',')
      await field.vm.$nextTick()
      expect(comma.defaultPrevented).toBe(true)
      expect(chips(field)).toEqual(['@supplier.example', 'anna@else.example', '@partner.example'])
    })

    it('adds what was typed when the field is left, and Backspace in an empty field removes the last entry', async () => {
      const field = mountField()

      await field.get('input').setValue('kim@else.example')
      await field.get('input').trigger('blur')
      expect(chips(field)).toEqual(['@supplier.example', 'kim@else.example'])

      key(field, 'Backspace')
      await field.vm.$nextTick()
      expect(chips(field)).toEqual(['@supplier.example'])
    })

    it('removes an entry with its Remove button, and takes a paste or a drop', async () => {
      const field = mountField()

      const remove = field.get('button[aria-label="Remove @supplier.example"]')
      expect(remove.attributes('aria-disabled')).toBeUndefined()
      expect(remove.attributes('aria-describedby')).toBeUndefined()
      await remove.trigger('click')
      expect(chips(field)).toEqual([])
      expect(dispatch(field, 'paste').defaultPrevented).toBe(false)
      expect(dispatch(field, 'drop').defaultPrevented).toBe(false)
      expect(input(field).readOnly).toBe(false)
      expect(field.get('.senders').classes()).not.toContain('locked')
    })
  })

  describe('locked', () => {
    it('is read only, says why on its Remove buttons, and stays in the tab order', async () => {
      const field = mountField({ locked: true, lockedDescribedBy: 'form-saving' })

      expect(input(field).readOnly).toBe(true)
      expect(field.get('input').attributes('aria-describedby')).toBe('senders-help')
      expect(field.get('.senders').classes()).toContain('locked')
      const remove = field.get('button[aria-label="Remove @supplier.example"]')
      expect(remove.attributes('aria-disabled')).toBe('true')
      expect(remove.attributes('aria-describedby')).toBe('form-saving')
      expect(remove.attributes('disabled')).toBeUndefined()
      ;(remove.element as HTMLButtonElement).focus()
      expect(document.activeElement).toBe(remove.element)
    })

    it('lets typing, a comma, Enter, Backspace, a paste, a drop and Remove change nothing', async () => {
      const field = mountField({ locked: true })

      await field.get('input').setValue('anna@else.example')
      expect(input(field).value).toBe('')
      const comma = key(field, ',')
      const enter = key(field, 'Enter')
      key(field, 'Backspace')
      const paste = dispatch(field, 'paste')
      const drop = dispatch(field, 'drop')
      await field.get('button[aria-label="Remove @supplier.example"]').trigger('click')
      await field.vm.$nextTick()

      expect(comma.defaultPrevented).toBe(true)
      expect(enter.defaultPrevented).toBe(true)
      expect(paste.defaultPrevented).toBe(true)
      expect(drop.defaultPrevented).toBe(true)
      expect(chips(field)).toEqual(['@supplier.example'])
      expect(field.emitted('update:modelValue')).toBeUndefined()
    })

    it('keeps a draft typed before the lock, also when the field is left, and adds it once the lock is gone', async () => {
      const field = mountField()
      await field.get('input').setValue('anna@else.example')
      await field.setProps({ locked: true })

      key(field, 'Enter')
      await field.get('input').trigger('blur')
      await field.vm.$nextTick()
      expect(input(field).value).toBe('anna@else.example')
      expect(chips(field)).toEqual(['@supplier.example'])
      expect(field.emitted('update:modelValue')).toBeUndefined()

      await field.setProps({ locked: false })
      await field.get('input').trigger('blur')
      expect(chips(field)).toEqual(['@supplier.example', 'anna@else.example'])
      expect(input(field).value).toBe('')
    })

    it('dims as every control that is unavailable', () => {
      const { descriptor } = parse(source)
      const css = descriptor.styles.map((style) => compileStyle({ source: style.content, filename: 'SenderListField.vue', id: 'data-v-test', scoped: style.scoped }).code).join('\n')

      expect(css).toMatch(/\.senders\.locked\[data-v-test\] \{\s*opacity: 0\.4;/)
    })
  })
})
