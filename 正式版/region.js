// 选区和检测点共用原图像素坐标，null 表示全图。选区边界计入人数。
(function (root) {
  'use strict';

  const finite = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const tolerance = (x, y, w, h) => 32 * Number.EPSILON * Math.max(1, Math.abs(x), Math.abs(y), w, h);
  function side(a, b, p, eps) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const cross = dx * (p.y - a.y) - dy * (p.x - a.x);
    return Math.abs(cross) <= eps * (Math.abs(dx) + Math.abs(dy)) ? 0 : Math.sign(cross);
  }
  function between(a, b, p, eps) {
    return p.x >= Math.min(a.x, b.x) - eps && p.x <= Math.max(a.x, b.x) + eps &&
           p.y >= Math.min(a.y, b.y) - eps && p.y <= Math.max(a.y, b.y) + eps;
  }
  function intersects(a, b, c, d, eps) {
    const u = side(a, b, c, eps), v = side(a, b, d, eps);
    const s = side(c, d, a, eps), t = side(c, d, b, eps);
    return (u * v < 0 && s * t < 0) ||
           (!u && between(a, b, c, eps)) || (!v && between(a, b, d, eps)) ||
           (!s && between(c, d, a, eps)) || (!t && between(c, d, b, eps));
  }

  function polygon(points) {
    if (!Array.isArray(points) || points.length < 3) return null;
    const vertices = [];
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
    for (const p of points) {
      if (!finite(p)) return null;
      vertices.push({ x: p.x, y: p.y });
      x = Math.min(x, p.x); y = Math.min(y, p.y);
      right = Math.max(right, p.x); bottom = Math.max(bottom, p.y);
    }
    const w = right - x, h = bottom - y, n = vertices.length;
    const eps = tolerance(x, y, w, h);
    if (w <= eps || h <= eps) return null;
    for (let i = 0; i < n; i++) {
      const a = vertices[i], b = vertices[(i + 1) % n], c = vertices[(i + 2) % n];
      if (Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps) return null;
      // 相邻边允许共线顺延，禁止原路折返。非相邻边连端点接触也视为自交。
      if (!side(a, b, c, eps) && !between(a, c, b, eps)) return null;
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        if (intersects(a, b, vertices[j], vertices[(j + 1) % n], eps)) return null;
      }
    }
    return { x, y, w, h, vertices };
  }

  function contains(p, roi) {
    if (!finite(p)) return false;
    if (!roi) return true;
    const { x, y, w, h, vertices } = roi, eps = tolerance(x, y, w, h);
    if (!(p.x >= x - eps && p.x <= x + w + eps && p.y >= y - eps && p.y <= y + h + eps)) return false;
    if (!vertices) return true;
    // 水平射线只计入跨越当前高度的半开边，避免在顶点处重复计数。
    let inside = false;
    for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
      const a = vertices[j], b = vertices[i];
      const direction = side(a, b, p, eps);
      if (!direction && between(a, b, p, eps)) return true;
      if ((a.y > p.y) !== (b.y > p.y) && (direction > 0) === (b.y > a.y)) inside = !inside;
    }
    return inside;
  }

  // 同一机位、相同视野下按宽高分别缩放，避免在每一帧重复验证边的相交关系。
  function scale(roi, sx, sy) {
    if (!roi) return null;
    if (![sx, sy].every(v => Number.isFinite(v) && v > 0)) throw RangeError('图像尺寸无效');
    const { x, y, w, h, vertices } = roi;
    const next = { x: x * sx, y: y * sy, w: w * sx, h: h * sy };
    if (vertices) next.vertices = vertices.map(p => ({ x: p.x * sx, y: p.y * sy }));
    return next;
  }
  const api = Object.freeze({
    polygon, contains,
    normalize: (roi, width, height) => scale(roi, 1 / width, 1 / height),
    map: (roi, width, height) => scale(roi, width, height)
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FlowRegion = api;
})(globalThis);
