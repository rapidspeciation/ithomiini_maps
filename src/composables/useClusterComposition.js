import { useDataStore } from '../stores/data'
import { readClusterLeaves } from '../utils/clusterLeaves'
import { combineSiteSegments, drawCompositionRing } from '../utils/clusterComposition'

const SOURCE = 'cluster-composition-source'
const LAYER = 'cluster-composition-rings'

/** MapLibre symbol images stay in map screenshots and exports. */
export function useClusterComposition(map) {
  const store = useDataStore()
  const memberCache = new Map()
  const imageBySignature = new Map()
  const registeredImages = new Set()
  let generation = 0
  let lastKey = ''
  let lastPointSource = null
  let pendingKey = ''
  let sites = null
  let attached = false
  let disposed = false
  let inFlightRefresh = null
  let inFlightStyle = null
  // MapLibre never answers work sent to a style that was replaced, so nothing may wait for it.
  const pendingRefresh = () => (inFlightStyle === map.value?.style ? inFlightRefresh : null)

  function removeImages(m, keep = new Set()) {
    for (const name of registeredImages) {
      if (keep.has(name)) continue
      if (m.hasImage(name)) {
        try { m.removeImage(name) } catch { /* Style may have changed. */ }
      }
      registeredImages.delete(name)
    }
  }

  function clear() {
    const m = map.value
    if (!m) return
    if (pendingKey) generation++
    if (m.getLayer(LAYER)) m.removeLayer(LAYER)
    if (m.getSource(SOURCE)) m.removeSource(SOURCE)
    removeImages(m)
    lastKey = ''
    pendingKey = ''
  }

  /** Called on every data or style rebuild with the new site registry. */
  function invalidate(_records, siteRegistry = sites) {
    sites = siteRegistry
    generation++
    lastKey = ''
    pendingKey = ''
    lastPointSource = null
    memberCache.clear()
    imageBySignature.clear()
  }

  function render(m, rings) {
    const usedImages = new Set()
    const features = rings.map(({ feature, composition }) => {
      const signature = JSON.stringify([feature.properties.individuals, composition.segments])
      let image = imageBySignature.get(signature)
      if (!image) {
        image = `cluster-ring-${generation}-${imageBySignature.size}`
        imageBySignature.set(signature, image)
      }
      if (!m.hasImage(image)) {
        m.addImage(image, drawCompositionRing(composition.segments, feature.properties.individuals), { pixelRatio: 2 })
      }
      registeredImages.add(image)
      usedImages.add(image)
      return {
        type: 'Feature',
        geometry: feature.geometry,
        properties: { image },
      }
    })

    const data = { type: 'FeatureCollection', features }
    const source = m.getSource(SOURCE)
    if (source) source.setData(data)
    else m.addSource(SOURCE, { type: 'geojson', data })
    if (!m.getLayer(LAYER)) m.addLayer({
      id: LAYER,
      type: 'symbol',
      source: SOURCE,
      layout: {
        'icon-image': ['get', 'image'],
        'icon-padding': 0,
        'icon-allow-overlap': true,
        'icon-ignore-placement': false,
        'icon-anchor': 'center',
      },
    })
    else m.moveLayer(LAYER)
    removeImages(m, usedImages)
  }

  async function runRefresh(existingTask) {
    const m = map.value
    if (disposed || !m?.isStyleLoaded() || m.__wingsExportPaused > 0) return
    if (store.visualizationMode !== 'clusters' || store.clusterSettings.compositionRings === false || !sites ||
        !m.getLayer('clusters') || !m.getLayer('cluster-count')) {
      clear()
      return
    }
    const pointSource = m.getSource('points-source')
    if (!pointSource) return
    if (pointSource !== lastPointSource) {
      invalidate()
      lastPointSource = pointSource
    }

    const visible = m.queryRenderedFeatures({ layers: ['clusters'] })
    const clusters = [...new Map(visible
      .filter(feature => Number.isInteger(feature.properties.cluster_id) && feature.properties.point_count > 0)
      .map(feature => [feature.properties.cluster_id, feature])).values()]
    const key = `${generation}:${clusters.map(feature => `${feature.properties.cluster_id}/${feature.properties.point_count}`).sort().join(',')}`
    if (key === lastKey && pendingKey === key) {
      if (existingTask) await existingTask.catch(() => {})
      return
    }
    if (key === lastKey && m.getLayer(LAYER)) return
    lastKey = key
    pendingKey = key
    const epoch = generation
    const rings = new Array(clusters.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(4, clusters.length) }, async () => {
      while (next < clusters.length) {
        const index = next++
        const feature = clusters[index]
        const memberKey = `${feature.properties.cluster_id}/${feature.properties.point_count}`
        let composition = memberCache.get(memberKey)
        if (!composition) {
          try {
            const members = await readClusterLeaves(pointSource, feature.properties.cluster_id, feature.properties.point_count)
            // A partial worker result must not produce a misleading ring.
            composition = members.length === feature.properties.point_count
              ? combineSiteSegments(members.map(member => sites.get(member.properties.site_key)))
              : null
          } catch { composition = null }
          if (epoch !== generation) return
          if (composition) memberCache.set(memberKey, composition)
        }
        if (composition) rings[index] = { feature, composition }
      }
    }))
    if (pendingKey === key) pendingKey = ''
    if (m.__wingsExportPaused > 0) {
      if (lastKey === key) lastKey = ''
      return
    }
    if (disposed || epoch !== generation || key !== lastKey ||
        store.visualizationMode !== 'clusters' || store.clusterSettings.compositionRings === false ||
        m.getSource('points-source') !== pointSource || !m.getLayer('clusters') || !m.getLayer('cluster-count')) return
    render(m, rings.filter(Boolean))
  }

  function refresh() {
    const existing = pendingRefresh()
    const task = runRefresh(existing)
    const tracked = existing ? Promise.allSettled([existing, task]).then(() => {}) : task
    inFlightRefresh = tracked
    inFlightStyle = map.value?.style
    tracked.finally(() => {
      if (inFlightRefresh === tracked) inFlightRefresh = null
    })
    return task
  }

  async function whenReady() {
    await pendingRefresh()?.catch(() => {})
  }

  function attach() {
    if (attached || !map.value) return
    map.value.on('idle', refresh)
    attached = true
  }

  function cleanup() {
    disposed = true
    generation++
    if (attached) map.value?.off('idle', refresh)
    attached = false
    clear()
  }

  return { invalidate, attach, refresh, whenReady, cleanup }
}
