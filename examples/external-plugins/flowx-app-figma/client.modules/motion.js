// 只改写还未发出的相邻输入。滚动累加相对距离，框选只需要最近的绝对位置。
export function mergeMotion(tail, input) {
  if (!tail || tail.type !== input.type) return false
  if (input.type === 'wheel' && input.zoom === tail.zoom && input.pan === tail.pan) {
    tail.dx += input.dx
    tail.dy += input.dy
    tail.x = input.x
    tail.y = input.y
    return true
  }
  if (input.type === 'drag' && input.phase === 'move' && ['start','move'].includes(tail.phase)) {
    tail.endX = input.endX
    tail.endY = input.endY
    return true
  }
  return false
}
