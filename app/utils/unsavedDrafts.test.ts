import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'

const page = new Window()
Object.assign(globalThis, {
  window: page,
  document: page.document,
  HTMLInputElement: page.HTMLInputElement,
  HTMLTextAreaElement: page.HTMLTextAreaElement,
})
const { trackUnsavedDrafts } = await import('./unsavedDrafts')
trackUnsavedDrafts()

const type = (html: string, value: string) => {
  document.body.innerHTML = html
  const field = document.body.firstElementChild as HTMLInputElement
  field.value = value
  field.dispatchEvent(new page.Event('input', { bubbles: true }) as any)
  return field
}

describe('hasUnsavedDraft', () => {
  test('a typed text counts until it is submitted or leaves the page', () => {
    expect(window.hasUnsavedDraft?.()).toBe(false)
    const note = type('<textarea></textarea>', 'une idée')
    expect(window.hasUnsavedDraft?.()).toBe(true)
    note.value = ''
    expect(window.hasUnsavedDraft?.()).toBe(false)
    note.value = 'une autre'
    note.remove()
    expect(window.hasUnsavedDraft?.()).toBe(false)
  })

  test('ignores fields that save themselves', () => {
    type('<input data-autosaves />', 'Mode')
    expect(window.hasUnsavedDraft?.()).toBe(false)
  })
})
