import { expect, it } from 'vitest'
import { ref } from 'vue'
import { trackNorthUp } from '../mapHelpers'

it('keeps the compass visible until both bearing and pitch return to zero', () => {
  const listeners = {}
  let pitch = 0
  let bearing = 0
  const northUp = ref(false)
  trackNorthUp({
    on: (event, callback) => { listeners[event] = callback },
    getPitch: () => pitch,
    getBearing: () => bearing,
  }, northUp)
  expect(northUp.value).toBe(true)
  pitch = 30
  listeners.pitch()
  expect(northUp.value).toBe(false)
  bearing = 15
  listeners.rotate()
  pitch = 0
  listeners.pitch()
  expect(northUp.value).toBe(false)
  bearing = 0
  listeners.rotate()
  expect(northUp.value).toBe(true)
})
