/** One photo for the viewer, from a gallery item or from an entry of the offline photo file. */
export function toSlide(item, localUrl = null) {
  const basis = item.media_creator_basis ?? item.creator_basis ?? null
  // A CC0 photo without a named author has a collection, never an invented author. A herbarium that holds the rights
  // did not take the photo either.
  const named = basis === 'cc0_uncredited' ? null : (item.media_creator ?? item.creator ?? null)
  const holdsRights = basis === 'media.rightsHolder'
  const creator = holdsRights ? null : named
  const rights = item.media_rights_holder ?? item.rights_holder ?? (holdsRights ? named : null)
  const collection = item.institution_code || item.source || item.source_name || null
  const license = item.media_license ?? item.license_code ?? null
  return {
    url: item.image_url,
    localUrl,
    context: { field: 'field', preserved: 'herbarium', herbarium: 'herbarium' }[item.photo_context] || 'other',
    license,
    licenseUrl: license ? (item.media_license_url ?? item.license_url ?? null) : null,
    safe: Boolean(license) && Boolean(item.media_commercial_safe ?? item.commercial_safe),
    creator,
    rights: rights && rights !== creator ? rights : null,
    collection,
    country: item.country || null,
    date: item.observation_date ? String(item.observation_date).slice(0, 10) : null,
    link: item.observation_url || item.source_url || null,
  }
}

/** The plant's lead photo first, then the gallery, each photo once. */
export function buildSlides(photos, lead, safeOnly = false) {
  const slides = photos.map(item => toSlide(item))
  if (lead) {
    const known = slides.findIndex(slide => slide.url === lead.image_url)
    const first = known >= 0 ? { ...slides.splice(known, 1)[0], localUrl: lead.url } : toSlide(lead, lead.url)
    slides.unshift(first)
  }
  return safeOnly ? slides.filter(slide => slide.safe) : slides
}
