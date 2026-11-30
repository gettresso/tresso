// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'vue/compiler-sfc'

/**
 * Building blocks rule 7: a control that is unavailable, disabled, busy or locked is drawn as it is, at one dim value,
 * opacity 0.4, and only once: never inside a row or a control that is dimmed as well. Text that says why stays at full
 * strength, so an item that carries its own reason dims only its control parts. Each rule below draws such a dim. Other
 * uses of opacity (past events, read items, fades, motion) are not this rule and are not checked here.
 */
const src = fileURLToPath(new URL('..', import.meta.url))

const DIMMED: { file: string; selector: string }[] = [
  { file: 'assets/main.css', selector: '.button:disabled' },
  { file: 'components/SegmentedControl.vue', selector: '.segment:disabled' },
  { file: 'components/calendar/MeetingLinkRow.vue', selector: '.switch:disabled' },
  { file: 'components/calendar/MeetingLinkRow.vue', selector: ".item[aria-disabled='true'] .mark" },
  { file: 'components/calendar/MeetingLinkRow.vue', selector: ".item[aria-disabled='true'] .label" },
  { file: 'components/calendar/MeetingLinkRow.vue', selector: ".item.danger[aria-disabled='true']" },
  { file: 'components/connect/ConnectSuccess.vue', selector: ".button[aria-disabled='true']" },
  { file: 'views/SettingsNotificationsView.vue', selector: ".save[aria-disabled='true']" },
  { file: 'views/SettingsNotificationsView.vue', selector: ".row-button[aria-disabled='true']" },
  { file: 'components/BulkBar.vue', selector: '.tool:disabled' },
  { file: 'components/BulkBar.vue', selector: '.link:disabled' },
  { file: 'components/SmartInboxManage.vue', selector: '.tool:disabled' },
  { file: 'components/SmartInboxManage.vue', selector: '.age:disabled' },
  { file: 'components/chat/ChatComposer.vue', selector: '.attach:disabled' },
  { file: 'components/chat/ChatComposer.vue', selector: '.field:disabled' },
  { file: 'components/chat/ChatPane.vue', selector: '.verdict:disabled' },
  { file: 'components/chat/ChatPane.vue', selector: '.tool:disabled' },
  { file: 'views/TriageView.vue', selector: '.decision:disabled' },
  { file: 'views/TriageView.vue', selector: '.hint:disabled' },
  { file: 'views/SettingsAssistantsView.vue', selector: ".switch[aria-disabled='true']" },
  { file: 'views/SettingsSmartInboxesView.vue', selector: ".row-button[aria-disabled='true']" },
  { file: 'components/ClassificationMenu.vue', selector: '.trigger:disabled' },
  { file: 'components/AttachmentList.vue', selector: '.download:disabled' },
  { file: 'components/AttachmentList.vue', selector: '.unavailable:disabled' },
  { file: 'views/SettingsUpdatesView.vue', selector: ".button[aria-disabled='true']" },
  { file: 'components/connect/AccountImportPaste.vue', selector: ".primary[aria-disabled='true']" },
  { file: 'components/connect/ConnectWhatsApp.vue', selector: '.place:disabled .ring' },
  { file: 'components/connect/ConnectWhatsApp.vue', selector: ".place[aria-disabled='true'] .ring" },
  { file: 'components/connect/ConnectWhatsApp.vue', selector: ".button[aria-disabled='true']" },
  { file: 'views/SettingsWhatsAppView.vue', selector: 'select:disabled' },
  { file: 'views/SettingsWhatsAppView.vue', selector: "select[aria-disabled='true']" },
  { file: 'views/SettingsWhatsAppView.vue', selector: ".button[aria-disabled='true']" },
  { file: 'views/SettingsWhatsAppBrowserView.vue', selector: ".button[aria-disabled='true']" },
  { file: 'components/ConversationList.vue', selector: '.check:disabled' },
  { file: 'components/TodoDetail.vue', selector: 'input:disabled' },
  { file: 'components/chat/ChatBubble.vue', selector: 'button.meta:disabled' },
  { file: 'components/AccountCard.vue', selector: '.name-field[readonly]' },
  { file: 'components/AccountCard.vue', selector: ".row-button[aria-disabled='true']" },
  { file: 'components/AccountCard.vue', selector: ".confirm .button[aria-disabled='true']" },
  { file: 'components/ServerAccountForm.vue', selector: ".save[aria-disabled='true']" },
  { file: 'components/ServerAccountForm.vue', selector: ".undo[aria-disabled='true']" },
  { file: 'components/connect/ImportPasswordForm.vue', selector: ".add[aria-disabled='true']" },
  { file: 'components/ReadingPane.vue', selector: '.tool:disabled' },
  { file: 'components/ReadingPane.vue', selector: '.verdict:disabled' },
]

/**
 * Files whose only dims are their unavailable controls' above: no row, card, label or line around a control dims with
 * it, so what explains the control stays readable. Notify me in the WhatsApp settings is the shared ToggleSwitch, which
 * dims itself.
 */
const ONLY_CONTROLS: string[] = [
  'components/connect/AccountImportPaste.vue',
  'components/connect/ConnectWhatsApp.vue',
  'views/SettingsWhatsAppView.vue',
  'views/SettingsWhatsAppBrowserView.vue',
  'components/ConversationList.vue',
  'components/TodoDetail.vue',
  'components/chat/ChatBubble.vue',
  'components/AccountCard.vue',
  'components/ServerAccountForm.vue',
  'components/ReadingPane.vue',
]

/** The CSS of a file: a stylesheet as it is, or a component's style blocks; comments left out. */
function css(file: string): string {
  const text = readFileSync(join(src, file), 'utf8')
  const styles = file.endsWith('.vue') ? parse(text, { filename: file }).descriptor.styles.map((style) => style.content).join('\n') : text
  return styles.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Splits where `cut` says so, outside parentheses and brackets: `:not(.a, .b)` and `[x='a b']` stay whole. */
function splitOutside(text: string, cut: (char: string) => boolean): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!
    depth += char === '(' || char === '[' ? 1 : char === ')' || char === ']' ? -1 : 0
    if (depth === 0 && cut(char)) {
      parts.push(text.slice(start, at))
      start = at + 1
    }
  }
  return [...parts, text.slice(start)].map((part) => part.trim()).filter((part) => part !== '')
}

/** Every rule (inside @media and @keyframes too) as its selectors and its declarations. */
function rules(text: string): { selectors: string[]; body: string }[] {
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selectors: splitOutside(match[1]!, (char) => char === ','), body: match[2]! }))
}

/** The compound selectors of a selector, outermost first: the last one is the element the rule draws. */
function compounds(selector: string): string[] {
  return splitOutside(selector.replace(/\s*[>+~]\s*/g, ' '), (char) => /\s/.test(char))
}

/** The element a selector draws: its last compound. */
function element(selector: string): string {
  return compounds(selector).slice(-1)[0]!
}

/**
 * A compound that only matches an unavailable control (disabled, locked, or a field read only while it saves); what a
 * `:not(...)` excludes does not count.
 */
function unavailable(compound: string): boolean {
  return /:disabled|\[aria-disabled=['"]true['"]\]|\[readonly\]/.test(compound.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, ''))
}

/** The opacity a rule sets, or null; `stroke-opacity` and the like are not it. */
function opacity(body: string): string | null {
  return /(?<![\w-])opacity:\s*([^;]+)/.exec(body)?.[1]?.trim() ?? null
}

/** The elements a file sets an opacity on. */
function dimmedIn(file: string): string[] {
  return rules(css(file))
    .filter((rule) => opacity(rule.body) !== null)
    .flatMap((rule) => rule.selectors.map(element))
}

/**
 * The parts an unavailable control dims instead of dimming as a whole, because it carries its own reason at full
 * strength: an app in the meeting link menu dims its check and name, not the line under them that says why, and a place
 * in the Connect WhatsApp dialog dims its ring, not the title and note that say what it means. Any other opacity inside
 * an unavailable control is a second dim.
 */
const PARTS: Record<string, string[]> = {
  ".item[aria-disabled='true']": ['.mark', '.label'],
  '.place:disabled': ['.ring'],
  ".place[aria-disabled='true']": ['.ring'],
}

describe('the one dim value of an unavailable control', () => {
  it.each(DIMMED)('draws $selector of $file at opacity 0.4', ({ file, selector }) => {
    const found = rules(css(file)).filter((rule) => rule.selectors.includes(selector))

    expect(found.map((rule) => opacity(rule.body))).toContain('0.4')
    expect(found.map((rule) => opacity(rule.body)).filter((value) => value !== null && value !== '0.4')).toEqual([])
  })

  it.each(ONLY_CONTROLS)('dims nothing in %s but its unavailable controls', (file) => {
    const dimmed = rules(css(file)).flatMap((rule) => (opacity(rule.body) === null ? [] : rule.selectors))

    expect(dimmed.sort()).toEqual(DIMMED.filter((entry) => entry.file === file).map((entry) => entry.selector).sort())
  })

  it('gives no unavailable control of these files another dim, a second dim inside it, or a grey text instead', () => {
    const wrong: string[] = []
    for (const file of new Set([...DIMMED.map((entry) => entry.file), ...ONLY_CONTROLS])) {
      // A control dimmed as a whole, here or by the global stylesheet, may not dim its parts as well.
      const wholes = new Set([...dimmedIn('assets/main.css'), ...dimmedIn(file)].filter(unavailable))
      for (const rule of rules(css(file))) {
        const value = opacity(rule.body)
        for (const selector of rule.selectors) {
          const parts = compounds(selector)
          const drawn = parts[parts.length - 1]!
          const outer = parts.slice(0, -1).join(' ')
          if (value !== null && unavailable(drawn) && value !== '0.4') {
            wrong.push(`${file}: ${selector} dims to ${value}`)
          }
          const namedPart = !wholes.has(outer) && (PARTS[outer] ?? []).includes(drawn)
          if (value !== null && parts.slice(0, -1).some(unavailable) && !namedPart) {
            wrong.push(`${file}: ${selector} dims again inside an unavailable control`)
          }
          if (parts.some(unavailable) && /(?<![\w-])color:\s*var\(--ink-3\)/.test(rule.body)) {
            wrong.push(`${file}: ${selector} greys its text instead of dimming`)
          }
        }
      }
    }

    expect(wrong).toEqual([])
  })

  it('keeps the reason under an unavailable meeting app, and the focus tint of its item, at full strength', () => {
    const dimmed = dimmedIn('components/calendar/MeetingLinkRow.vue')

    // The reason is .via, in the .names column. Only Remove meeting link dims as a whole: its reason is the kept sentence.
    expect(dimmed.filter((part) => /^\.(?:via|names)(?![\w-])/.test(part))).toEqual([])
    expect(dimmed.filter((part) => /^\.item(?![\w-])/.test(part) && !part.includes('.danger'))).toEqual([])
  })

  it('dims a locked permission switch once, and no text of a permission', () => {
    const dimmed = rules(css('views/SettingsAssistantsView.vue'))
      .filter((rule) => opacity(rule.body) !== null)
      .flatMap((rule) => rule.selectors.map(compounds))

    // The switch sits in .perm, in .perm-grid, in .perms: none of them dims.
    expect(dimmed.filter((parts) => /^\.perms?(?![\w-])|^\.perm-grid(?![\w-])/.test(parts[parts.length - 1]!)).map((parts) => parts.join(' '))).toEqual([])
    // A never allowed or revoked permission says so in words at full strength; its name, note and scope stay readable.
    expect(dimmed.filter((parts) => parts.some((part) => /\.perm-(?:text|label|note|never|scope)(?![\w-])/.test(part))).map((parts) => parts.join(' '))).toEqual([])
    expect(dimmed.map((parts) => parts[parts.length - 1]!).filter((part) => part.startsWith('.switch'))).toEqual([".switch[aria-disabled='true']"])
  })
})
