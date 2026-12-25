import { ref } from 'vue'
import { MAP_STYLES, offlineStyleFor } from '../utils/mapStyles'
import { isOffline } from '../utils/connectivity'

export function useStyleSwitcher(map, addDataLayer, callbacks = {}) {
  const currentStyle = ref(callbacks.initialStyle && MAP_STYLES[callbacks.initialStyle] ? callbacks.initialStyle : 'dark')
  const { recreateClusterExtentCircle, setStyleChanging, onStyleStart, onStyleReady, onStyleIdle } = callbacks

  // Generation counter prevents stale style.load callbacks from running
  // when the user switches styles rapidly (e.g. streets → terrain before
  // the streets style.load fires).
  let switchGeneration = 0
  let lastLoadedStyle = currentStyle.value
  let cleanupPending = null

  const hasParsedStyle = (target) => {
    if (typeof target?.getStyle !== 'function') return false
    try {
      return Boolean(target.getStyle())
    } catch {
      return false
    }
  }

  const switchStyle = (requested, options = {}) => {
    const target = map.value
    // Without a connection a remote basemap cannot load: its offline counterpart takes its place.
    const styleName = isOffline() && MAP_STYLES[requested] && !MAP_STYLES[requested].offline
      ? offlineStyleFor(requested) : requested
    const styleConfig = MAP_STYLES[styleName]
    if (!target || !styleConfig) return

    cleanupPending?.()
    cleanupPending = null

    const previousStyle = lastLoadedStyle
    const gen = ++switchGeneration
    const isCurrent = () => gen === switchGeneration && map.value === target
    currentStyle.value = styleName
    setStyleChanging?.(true)
    onStyleStart?.()

    let idleTimer = null
    let onIdle = null
    let onStyleLoad = null
    let onStyleError = null

    const detachAll = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
      if (onStyleLoad) {
        target.off?.('style.load', onStyleLoad)
        onStyleLoad = null
      }
      if (onIdle) {
        target.off?.('idle', onIdle)
        onIdle = null
      }
      if (onStyleError) {
        target.off?.('error', onStyleError)
        onStyleError = null
      }
    }
    cleanupPending = detachAll

    // A diff can leave the previous style loaded during a URL fetch, apply
    // responses out of order and finish without emitting style.load. A full
    // replacement cancels the previous request and emits style.load for both
    // URL and inline styles. MapLibre keeps the current camera throughout.
    onStyleLoad = () => {
      onStyleLoad = null
      if (onStyleError) {
        target.off?.('error', onStyleError)
        onStyleError = null
      }
      if (!isCurrent()) return
      lastLoadedStyle = styleName
      addDataLayer({ skipZoom: true, fromStyleSwitch: true })
      onStyleReady?.()

      onIdle = () => {
        onIdle = null
        if (!isCurrent()) return
        onStyleIdle?.()
        recreateClusterExtentCircle?.()
        idleTimer = setTimeout(() => {
          idleTimer = null
          if (isCurrent()) setStyleChanging?.(false)
        }, 100)
      }
      target.once('idle', onIdle)
    }

    onStyleError = () => {
      if (!isCurrent() || hasParsedStyle(target)) return
      detachAll()
      const fallbackStyle = previousStyle && previousStyle !== styleName && MAP_STYLES[previousStyle]
        ? previousStyle
        : null
      if (!options.isFallback && fallbackStyle) {
        switchStyle(fallbackStyle, { isFallback: true })
      } else if (!styleConfig.offline) {
        switchStyle(offlineStyleFor(styleName), { isFallback: true })
      } else {
        setStyleChanging?.(false)
      }
    }

    target.once('style.load', onStyleLoad)
    target.on?.('error', onStyleError)
    target.setStyle(styleConfig.style, { diff: false })
  }

  return {
    currentStyle,
    switchStyle
  }
}
