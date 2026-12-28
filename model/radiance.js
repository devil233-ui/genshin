/**
 * 原神「捕获明光」预测（明光单计数器模型）。
 *
 * 模型来源：一棵平衡树《用一亿抽，教你预测原神捕获明光》公开的计数器模型：
 * - 明光值 0~9 点，小保底出五星时按当前明光值决定触发明光的概率：
 *   0~5 点 0%，6 点 1%，7 点 5%，8 点 25%，9 点及以上 100%
 * - 触发明光 → 明光值重置为 3 点
 * - 小保底没歪（普通 UP）→ 明光值 -2，最低 0
 * - 小保底歪了（常驻角色）→ 明光值 +3
 * - 大保底出五星 → 明光值不变
 * - 只有角色活动祈愿（含角色活动祈愿 II）参与计算，两个池子共用一个明光值
 *
 * 游戏导出的抽卡记录不区分「普通 UP」和「捕获明光」，所以这里用前向概率
 * 递推（隐马尔可夫滤波）维护明光值的概率分布，再据此给出下次的概率。
 */

/** 各明光值对应的触发概率（下标即明光值，9 表示 9 点及以上） */
export const RADIANCE_PROB = [0, 0, 0, 0, 0, 0, 0.01, 0.05, 0.25, 1]
const MAX_COUNTER = 9
/** 5.0 版本上线时间（北京时间），捕获明光从 5.0 开始生效 */
export const RADIANCE_VERSION_TIME = "2024-08-28 00:00:00"

function normalize(dist) {
  const sum = dist.reduce((a, b) => a + b, 0)
  if (!(sum > 0)) return dist
  return dist.map(v => v / sum)
}

/** 从状态分布出发，处理一次五星结果，返回新的状态分布 */
export function stepRadiance(dist, outcome) {
  if (outcome === "guaranteed_up") return dist.slice()
  const out = new Array(MAX_COUNTER + 1).fill(0)
  for (let c = 0; c <= MAX_COUNTER; c++) {
    const p = RADIANCE_PROB[c]
    const prob = dist[c] || 0
    if (!prob) continue
    if (outcome === "off_banner") {
      out[Math.min(MAX_COUNTER, c + 3)] += prob * (1 - p) * 0.5
    } else if (outcome === "ordinary_up") {
      out[Math.max(0, c - 2)] += prob * (1 - p) * 0.5
    } else if (outcome === "radiance") {
      out[3] += prob * p
    } else if (outcome === "up_unknown") {
      // 记录里只能看到「UP 角色」，分不清是普通 UP 还是明光
      out[3] += prob * p
      out[Math.max(0, c - 2)] += prob * (1 - p) * 0.5
    } else {
      return dist.slice()
    }
  }
  return normalize(out)
}

let stationaryCache = null
/** 长期分布：记录起点未知时作为初始分布 */
export function stationaryRadiance() {
  if (stationaryCache) return stationaryCache
  // 完整转移：每次小保底按当前明光值混合三种结果
  let cur = new Array(MAX_COUNTER + 1).fill(1 / (MAX_COUNTER + 1))
  for (let i = 0; i < 2000; i++) {
    const next = new Array(MAX_COUNTER + 1).fill(0)
    for (let c = 0; c <= MAX_COUNTER; c++) {
      const p = RADIANCE_PROB[c]
      next[3] += cur[c] * p
      next[Math.max(0, c - 2)] += cur[c] * (1 - p) * 0.5
      next[Math.min(MAX_COUNTER, c + 3)] += cur[c] * (1 - p) * 0.5
    }
    cur = normalize(next)
  }
  stationaryCache = cur
  return cur
}

/**
 * 根据角色池的五星序列推算明光值分布和下次概率
 * @param {Array<{isUp:boolean, time?:string}>} fiveStars 五星列表，从旧到新
 * @param {object} opt
 * @param {"version_5_0"|"unknown"} [opt.start] 记录起点：5.0 版本开始（从 3 点起算）或不确定（长期分布）
 * @returns {null | {
 *   counter:number, confidence:number, distribution:number[],
 *   smallRadiance:number, smallFeatured:number, nextRadiance:number, nextFeatured:number,
 *   currentPity:"small"|"guaranteed", count:number, start:string
 * }}
 */
export function predictRadiance(fiveStars, opt = {}) {
  if (!Array.isArray(fiveStars) || !fiveStars.length) return null
  const start = opt.start || "unknown"
  let dist = start === "version_5_0" ? (() => {
    const d = new Array(MAX_COUNTER + 1).fill(0)
    d[3] = 1
    return d
  })() : stationaryRadiance()

  let prevUp = true
  let count = 0
  for (const item of fiveStars) {
    if (!item) continue
    if (item.time && item.time < RADIANCE_VERSION_TIME) {
      prevUp = !!item.isUp
      continue
    }
    let outcome
    if (!item.isUp) outcome = "off_banner"
    else if (!prevUp) outcome = "guaranteed_up"
    else outcome = "up_unknown"
    dist = stepRadiance(dist, outcome)
    prevUp = !!item.isUp
    count++
  }

  let counter = 0
  for (let i = 1; i <= MAX_COUNTER; i++) if (dist[i] > dist[counter]) counter = i
  const confidence = dist[counter] * 100

  let smallRadiance = 0
  let smallFeatured = 0
  for (let c = 0; c <= MAX_COUNTER; c++) {
    const p = RADIANCE_PROB[c]
    smallRadiance += dist[c] * p
    smallFeatured += dist[c] * (p + (1 - p) * 0.5)
  }

  const currentPity = prevUp ? "small" : "guaranteed"
  const nextRadiance = currentPity === "guaranteed" ? 0 : smallRadiance
  const nextFeatured = currentPity === "guaranteed" ? 1 : smallFeatured

  return {
    counter,
    confidence,
    distribution: dist.map(v => v * 100),
    smallRadiance: smallRadiance * 100,
    smallFeatured: smallFeatured * 100,
    nextRadiance: nextRadiance * 100,
    nextFeatured: nextFeatured * 100,
    currentPity,
    count,
    start,
  }
}

/** 概率文本：0.01% 以下显示 <0.01%，99.995% 以上显示 100%（或 >99.99%） */
export function formatRadiancePercent(value) {
  const v = Number(value) || 0
  if (v > 0 && v < 0.01) return "<0.01%"
  if (v >= 99.999) return "100%"
  if (v >= 99.995) return ">99.99%"
  return `${Number(v.toFixed(2))}%`
}
