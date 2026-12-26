import { onScopeDispose, shallowRef, watch } from 'vue'
import { useOfflinePacksStore } from '../stores/offlinePacksStore'
import { fetchLocal } from '../utils/connectivity'
import { log } from '../utils/logger'

const FOLDER = `${import.meta.env.BASE_URL}data/hostplants_offline/`

/** The lead photo of each host plant with its credit: from the offline pack when it is here, else from the site. */
export function useHostPlantThumbs() {
  const packs = useOfflinePacksStore()
  const bundle = shallowRef(null)
  const credits = shallowRef(new Map())
  let reading = Promise.resolve()

  async function readCredits() {
    try {
      const response = await fetchLocal(`${FOLDER}hostplant_thumbs_manifest.json`, { what: 'The photo credits' })
      if (!response.ok) throw new Error(`The photo credits returned ${response.status}`)
      credits.value = new Map((await response.json()).thumbnails.map(thumb => [thumb.slug, thumb]))
    } catch (error) {
      log.data.warn('Host plant photo credits:', error)
    }
  }
  let current = 0
  // The pack may be installed, updated or removed while the guide is open.
  watch(() => packs.hostPlantThumbsUrl, () => {
    const mine = ++current
    bundle.value = null
    reading = packs.readHostPlantThumbBundle().then(async found => {
      if (mine !== current) return
      bundle.value = found
      if (!found && !credits.value.size) await readCredits()
    })
  }, { immediate: true })
  onScopeDispose(() => { current++ })

  const src = slug => bundle.value?.url(slug) || `${FOLDER}thumbs/${slug}.webp`
  const credit = slug => bundle.value?.entries[slug] || credits.value.get(slug) || null
  /** The credit once it is read, for a click that comes first. */
  const creditWhenRead = async slug => { if (!credit(slug)) await reading; return credit(slug) }
  return { src, credit, creditWhenRead }
}
