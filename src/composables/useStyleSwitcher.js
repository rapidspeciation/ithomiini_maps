import { ref } from 'vue'
import { MAP_STYLES } from '../utils/mapStyles'

export function useStyleSwitcher(map, addDataLayer, callbacks = {}) {
  const currentStyle = ref(callbacks.initialStyle && MAP_STYLES[callbacks.initialStyle] ? callbacks.initialStyle : 'dark')
  const { recreateClusterExtentCircle, setStyleChanging, onStyleStart, onStyleReady, onStyleIdle } = callbacks

  // Generation counter prevents stale style.load callbacks from running
  // when the user switches styles rapidly (e.g. streets → terrain before
  // the streets style.load fires).
  let switchGeneration = 0

  const switchStyle = (styleName) => {
    const target = map.value
    const styleConfig = MAP_STYLES[styleName]
    if (!target || !styleConfig) return

    const gen = ++switchGeneration
    const isCurrent = () => gen === switchGeneration && map.value === target
    currentStyle.value = styleName
    setStyleChanging?.(true)
    onStyleStart?.()

    // A diff can leave the previous style loaded during a URL fetch, apply
    // responses out of order and finish without emitting style.load. A full
    // replacement cancels the previous request and emits style.load for both
    // URL and inline styles. MapLibre keeps the current camera throughout.
    target.once('style.load', () => {
      if (!isCurrent()) return
      addDataLayer({ skipZoom: true, fromStyleSwitch: true })
      onStyleReady?.()

      target.once('idle', () => {
        if (!isCurrent()) return
        onStyleIdle?.()
        recreateClusterExtentCircle?.()
        setTimeout(() => {
          if (isCurrent()) setStyleChanging?.(false)
        }, 100)
      })
    })
    target.setStyle(styleConfig.style, { diff: false })
  }

  return {
    currentStyle,
    switchStyle
  }
}
