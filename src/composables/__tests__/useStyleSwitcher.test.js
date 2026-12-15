// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'
import { MAP_STYLES } from '../../utils/mapStyles'
import { useStyleSwitcher } from '../useStyleSwitcher'

afterEach(() => vi.useRealTimers())

function setup() {
  vi.useFakeTimers()
  const listeners = new Map()
  function fire(event) {
    const pending = listeners.get(event) || []
    listeners.delete(event)
    pending.forEach(listener => listener())
  }
  const map = shallowRef({
    once(event, listener) {
      listeners.set(event, [...(listeners.get(event) || []), listener])
    },
    setStyle: vi.fn(),
    isStyleLoaded: () => true,
  })
  const add = vi.fn()
  const callbacks = {
    setStyleChanging: vi.fn(),
    onStyleStart: vi.fn(),
    onStyleReady: vi.fn(),
    onStyleIdle: vi.fn(),
    recreateClusterExtentCircle: vi.fn(),
  }
  return { map, fire, add, ...callbacks, ...useStyleSwitcher(map, add, callbacks) }
}

describe('useStyleSwitcher', () => {
  it('ignores old-style readiness and early styledata throughout a slow URL fetch', () => {
    const { map, fire, add, switchStyle, onStyleReady } = setup()
    switchStyle('stadia-terrain')
    expect(map.value.setStyle).toHaveBeenCalledWith(MAP_STYLES['stadia-terrain'].style, { diff: false })
    fire('styledata')
    vi.advanceTimersByTime(6000)
    expect(add).not.toHaveBeenCalled()
    expect(onStyleReady).not.toHaveBeenCalled()

    // A parsed style accepts layers while its tiles are still loading.
    map.value.isStyleLoaded = () => false
    fire('style.load')
    fire('styledata')
    fire('style.load')
    expect(add).toHaveBeenCalledExactlyOnceWith({ skipZoom: true, fromStyleSwitch: true })
    expect(onStyleReady).toHaveBeenCalledTimes(1)
  })

  it.each(['terrain', 'streets', 'satellite'])('listens before applying inline %s', key => {
    const { map, switchStyle, fire, add } = setup()
    map.value.setStyle.mockImplementation(() => fire('style.load'))
    switchStyle(key)
    expect(map.value.setStyle).toHaveBeenCalledWith(MAP_STYLES[key].style, { diff: false })
    expect(add).toHaveBeenCalledTimes(1)
  })

  it('only restores the last of three overlapping replacements', () => {
    const { switchStyle, currentStyle, fire, add, onStyleReady, recreateClusterExtentCircle } = setup()
    switchStyle('light')
    switchStyle('terrain')
    switchStyle('dark')
    fire('style.load')
    fire('idle')
    expect(currentStyle.value).toBe('dark')
    expect(add).toHaveBeenCalledTimes(1)
    expect(onStyleReady).toHaveBeenCalledTimes(1)
    expect(recreateClusterExtentCircle).toHaveBeenCalledTimes(1)
  })

  it('ignores stale idle events and delayed cleanup during a newer switch', () => {
    const { switchStyle, fire, setStyleChanging, onStyleIdle, onStyleStart } = setup()
    switchStyle('light')
    fire('style.load')
    switchStyle('dark')
    fire('idle')
    expect(onStyleIdle).not.toHaveBeenCalled()
    fire('style.load')
    fire('idle')
    switchStyle('streets')
    vi.advanceTimersByTime(100)
    expect(setStyleChanging).toHaveBeenCalledTimes(3)
    expect(onStyleStart).toHaveBeenCalledTimes(3)
    fire('style.load')
    fire('idle')
    vi.advanceTimersByTime(100)
    expect(setStyleChanging).toHaveBeenLastCalledWith(false)
    expect(onStyleIdle).toHaveBeenCalledTimes(2)
  })

  it('does not mutate a replacement map when the original finishes loading', () => {
    const { map, switchStyle, fire, add } = setup()
    switchStyle('dark')
    map.value = {}
    fire('style.load')
    expect(add).not.toHaveBeenCalled()
  })
})
