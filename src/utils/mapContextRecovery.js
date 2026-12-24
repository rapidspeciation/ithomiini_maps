/**
 * Keep the map alive when the browser drops its graphics context before the basemap style has loaded.
 *
 * MapLibre saves the loaded style when the context is lost and puts it back when the context returns. With no style
 * loaded yet it saves nothing, then fails with "Cannot read properties of null (reading 'imageManager')" and the map
 * stays blank. Asking for the style again just before MapLibre's own handler runs avoids both.
 *
 * The events do not bubble, so they are caught on their way down, at the container, ahead of the canvas.
 */
export function recoverEarlyContextLoss(map, container, getStyle) {
  let lostWithoutStyle = false
  const onLost = () => { lostWithoutStyle = !map.getStyle() }
  const onRestored = () => {
    if (!lostWithoutStyle) return
    lostWithoutStyle = false
    map.setStyle(getStyle(), { diff: false })
  }
  container.addEventListener('webglcontextlost', onLost, true)
  container.addEventListener('webglcontextrestored', onRestored, true)
  map.once('remove', () => {
    container.removeEventListener('webglcontextlost', onLost, true)
    container.removeEventListener('webglcontextrestored', onRestored, true)
  })
}
