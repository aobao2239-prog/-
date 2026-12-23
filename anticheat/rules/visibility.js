'use strict';
// 视野过滤的几何部分。原则：只有能证明“接下来一小段时间内都看不见”才隐藏。
const SIDES = 8, EPS = 1e-9;

/** 射线到矩形的距离（以方向向量长度为单位）；不相交返回 Infinity。 */
function rayBox(ox, oy, dx, dy, b) {
  let near = 0, far = Infinity;
  for (const [o, d, lo, hi] of [[ox, dx, b.x1, b.x2], [oy, dy, b.y1, b.y2]]) {
    if (d === 0) { if (o < lo || o > hi) return Infinity; continue; }
    const a = (lo - o) / d, c = (hi - o) / d;
    near = Math.max(near, Math.min(a, c));
    far = Math.min(far, Math.max(a, c));
  }
  return near <= far ? near : Infinity;
}

const segmentHits = (a, b, box) => rayBox(a[0], a[1], b[0] - a[0], b[1] - a[1], box) <= 1;

/** 保留多边形中 sign * 坐标 <= sign * limit 的部分。 */
function clip(poly, axis, sign, limit) {
  const out = [], over = (p) => sign * (p[axis] - limit);
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length], a = over(p), b = over(q);
    if (a <= 0) out.push(p);
    if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
      const t = a / (a - b);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  });
  return out;
}

/**
 * 玩家中心在移动 reach 米内可能到达的区域，再外扩 grow 米（身体），用凸多边形包住。
 * 如果来不及绕过一面墙，就把墙后的部分切掉，否则贴着薄墙就能“看”到墙后。
 */
function region(x, y, reach, radius, grow, walls, bounds) {
  const size = (reach + grow) / Math.cos(Math.PI / SIDES) + EPS;
  let poly = Array.from({ length: SIDES }, (_, i) => {
    const a = (2 * Math.PI * i) / SIDES;
    return [x + Math.cos(a) * size, y + Math.sin(a) * size];
  });
  const back = radius - grow; // 中心离墙至少 radius，身体可以贴到墙面
  const c = [x, y];
  for (const [axis, sign, face] of [[0, -1, bounds.x1], [0, 1, bounds.x2], [1, -1, bounds.y1], [1, 1, bounds.y2]]) {
    poly = clip(poly, axis, sign, face - sign * back + sign * EPS);
  }
  for (const w of walls) {
    const lo = [w.x1, w.y1], hi = [w.x2, w.y2];
    for (const axis of [0, 1]) {
      for (const [sign, face] of [[1, lo[axis]], [-1, hi[axis]]]) {
        const line = face - sign * radius;          // 中心越过这条线才算绕到墙的另一侧
        const gap = sign * (line - c[axis]);
        if (gap < -EPS || gap >= reach) continue;
        const half = Math.sqrt(reach * reach - gap * gap), o = 1 - axis;
        if (c[o] - half >= lo[o] - radius && c[o] + half <= hi[o] + radius) {
          poly = clip(poly, axis, sign, face - sign * back + sign * EPS);
        }
      }
    }
  }
  return poly;
}

/**
 * 两个凸区域之间的所有连线是否都被同一面墙挡住。
 * 固定一端时，矩形墙的“影子”是凸集，所以只查顶点两两连线就等于查了全部连线。
 */
function hidden(from, to, walls) {
  return walls.some((w) => from.every((a) => to.every((b) => segmentHits(a, b, w))));
}

module.exports = { rayBox, segmentHits, region, hidden };
