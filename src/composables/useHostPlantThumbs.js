import { onScopeDispose, shallowRef, watch } from 'vue'
import { useOfflinePacksStore } from '../stores/offlinePacksStore'
import { fetchLocal, online } from '../utils/connectivity'
import { getThumbnailUrl } from '../utils/imageProxy'
import { log } from '../utils/logger'

const DATA = `${import.meta.env.BASE_URL}data/`
const FOLDER = `${DATA}hostplants_offline/`

/**
 * The lead photo of each host plant with its credit: from the offline pack when it is here, else from the site. Every
 * function takes the `photo` of a host, and offline knows only the photos of the pack.
 */
export function useHostPlantThumbs() {
  const packs = useOfflinePacksStore()
  const bundle = shallowRef(null)
  const credits = shallowRef(new Map())
  const previews = shallowRef(new Map())
  let reading = Promise.resolve()

  async function readBySlug(url, what, entriesOf) {
    try {
      const response = await fetchLocal(url, { what })
      if (!response.ok) throw new Error(`${what} returned ${response.status}`)
      return entriesOf(await response.json())
    } catch (error) {
      log.data.warn('Host plant photos:', error)
      return new Map()
    }
  }
  async function readCredits() {
    credits.value = await readBySlug(`${FOLDER}hostplant_thumbs_manifest.json`, 'The photo credits',
      json => new Map(json.thumbnails.map(thumb => [thumb.slug, thumb])))
  }
  let previewing = null // asked for once, and again when the connection is back
  let current = 0
  // The pack may be installed, updated, repaired or removed while the guide is open.
  watch(() => [packs.hostPlantThumbsUrl, packs.hostPlantThumbsVersion], () => {
    const mine = ++current
    bundle.value = null
    reading = packs.readHostPlantThumbBundle().then(async found => {
      if (mine !== current) return
      bundle.value = found
      if (!found && online.value && !credits.value.size) await readCredits()
    })
  }, { immediate: true })
  watch(online, connected => {
    if (!connected) return
    if (!bundle.value && !credits.value.size) reading = reading.then(readCredits)
    if (!previews.value.size) previewing = null
  })
  onScopeDispose(() => { current++ })

  // A few plants have gallery photos but no small copy: their first photo comes from the gallery's preview file.
  function preparePreview(photo) {
    if (!online.value || !photo?.total || photo.thumb) return
    previewing ??= readBySlug(`${DATA}host_plants/host_plant_gallery_preview.json`, 'The photo previews',
      json => new Map([...json.items].reverse().map(item => [item.host_taxon_slug, item])))
      .then(found => { previews.value = found })
  }

  const saved = photo => Boolean(bundle.value?.entries[photo.slug])
  const credit = photo => bundle.value?.entries[photo.slug] || (photo.thumb ? credits : previews).value.get(photo.slug) || null
  function src(photo) {
    if (saved(photo)) return bundle.value.url(photo.slug)
    if (!online.value) return null
    if (photo.thumb) return `${FOLDER}thumbs/${photo.slug}.webp`
    const preview = previews.value.get(photo.slug)
    return preview ? getThumbnailUrl(preview.image_url, 400) : null
  }
  /** The credit once it is read, for a click that comes first. */
  const creditWhenRead = async photo => { if (photo.thumb && !credit(photo)) await reading; return credit(photo) }
  return { src, saved, credit, creditWhenRead, preparePreview }
}
