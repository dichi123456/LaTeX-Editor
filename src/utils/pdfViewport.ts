// 页号从 1 开始。二分查找首个可见页，滚动时只访问附近页面。
export function visiblePages(
  pages: ArrayLike<{ getBoundingClientRect(): { top: number; bottom: number } }>,
  rect: { top: number; bottom: number }
) {
  let lo = 0, hi = pages.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (pages[mid].getBoundingClientRect().bottom <= rect.top) lo = mid + 1
    else hi = mid
  }
  let end = lo
  while (end + 1 < pages.length && pages[end + 1].getBoundingClientRect().top < rect.bottom) end++
  const startPage = Math.max(1, lo - 1)
  const endPage = Math.min(pages.length, end + 3)
  let current = lo + 1
  for (let i = lo; i <= end; i++) {
    if (pages[i].getBoundingClientRect().top < (rect.top + rect.bottom) / 2) current = i + 1
  }
  return { startPage, endPage, current }
}

// SyncTeX 使用未旋转页面左上角的坐标。按画布实际显示尺寸换算，避免缩放和取整误差。
export function inversePoint(u: number, v: number, width: number, height: number, rotation: number) {
  const angle = ((rotation % 360) + 360) % 360
  if (angle === 90) return { x: v * width, y: (1 - u) * height }
  if (angle === 180) return { x: (1 - u) * width, y: (1 - v) * height }
  if (angle === 270) return { x: (1 - v) * width, y: u * height }
  return { x: u * width, y: v * height }
}
