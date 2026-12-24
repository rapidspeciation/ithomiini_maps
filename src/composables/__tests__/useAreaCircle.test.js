import { describe, expect, it } from 'vitest'
import { freeCircle } from '../useAreaCircle'

const reach = ({ x, y }, box) => Math.hypot(x - Math.max(box.x, Math.min(x, box.x + box.width)), y - Math.max(box.y, Math.min(y, box.y + box.height)))

describe('room for the circle', () => {
  it('fills an empty map from its middle', () => {
    const { x, y, r } = freeCircle(600, 400, [])
    expect([x, y]).toEqual([300, 200])
    expect(r).toBeGreaterThan(185)
  })

  it('stays clear of the controls at the top and the legend in a corner', () => {
    const boxes = [{ x: 10, y: 10, width: 360, height: 132 }, { x: 570, y: 20, width: 36, height: 142 }, { x: 10, y: 612, width: 200, height: 146 }]
    const free = freeCircle(626, 768, boxes)
    for (const box of boxes) expect(reach(free, box)).toBeGreaterThanOrEqual(free.r + 10)
    expect(free.r).toBeGreaterThan(230)
    expect(free.x - free.r).toBeGreaterThanOrEqual(10)
    expect(free.y + free.r).toBeLessThanOrEqual(758)
  })

  it('gives up when the controls leave no room', () => {
    expect(freeCircle(300, 300, [{ x: 100, y: 100, width: 100, height: 100 }])).toBeNull()
  })
})
