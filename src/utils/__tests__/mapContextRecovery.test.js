import { describe, expect, it } from 'vitest'
import { recoverEarlyContextLoss } from '../mapContextRecovery'

// The parts of MapLibre 5.16 that matter here: what it saves on a lost context and what it reads on a restored one.
function setup(loadedStyle) {
  const container = document.createElement('div')
  const canvas = container.appendChild(document.createElement('canvas'))
  const errors = []
  const requested = []
  let saved = null
  let onRemove = null
  const map = {
    style: { loaded: loadedStyle, imageManager: {} },
    getStyle() { return this.style?.loaded },
    setStyle(style) { requested.push(style); this.style = { loaded: undefined, imageManager: {} } },
    once(_event, handler) { onRemove = handler },
    remove() { delete this.style; onRemove() },
  }
  canvas.addEventListener('webglcontextlost', () => { saved = map.getStyle(); map.style = null })
  canvas.addEventListener('webglcontextrestored', () => {
    if (saved) map.style = { loaded: saved, imageManager: {} }
    try { map.style.imageManager.images = {} } catch (error) { errors.push(error.message) }
  })
  const send = type => canvas.dispatchEvent(new Event(type)) // like the real events, these do not bubble
  return { map, container, errors, requested, send }
}

describe('recoverEarlyContextLoss', () => {
  it('reproduces the MapLibre error without the guard', () => {
    const { errors, send } = setup(undefined)
    send('webglcontextlost')
    send('webglcontextrestored')
    expect(errors).toEqual([expect.stringContaining("reading 'imageManager'")])
  })

  it('asks for the current style again when the context was lost before a style had loaded', () => {
    const { map, container, errors, requested, send } = setup(undefined)
    let style = 'light'
    recoverEarlyContextLoss(map, container, () => style)
    send('webglcontextlost')
    style = 'dark' // the visitor switched meanwhile
    send('webglcontextrestored')
    expect(errors).toEqual([])
    expect(requested).toEqual(['dark'])
  })

  it('leaves a loaded style to MapLibre', () => {
    const { map, container, errors, requested, send } = setup({ layers: [] })
    recoverEarlyContextLoss(map, container, () => 'light')
    send('webglcontextlost')
    send('webglcontextrestored')
    expect(errors).toEqual([])
    expect(requested).toEqual([])
  })

  it('stops listening once the map is removed', () => {
    const { map, container, requested, send } = setup(undefined)
    recoverEarlyContextLoss(map, container, () => 'light')
    send('webglcontextlost')
    map.remove()
    container.querySelector('canvas').dispatchEvent(new Event('webglcontextrestored'))
    expect(requested).toEqual([])
  })
})
