// 密度场只随选区、面积和人头位置改变。调整阈值只需重新着色。
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const ground = node ? require('./calibration.js') : root.FlowCalibration;
  const regionTools = node ? require('./region.js') : root.FlowRegion;
  const radius = 1.5; // 米，双权核的支撑半径
  const colors = [[54,155,246], [255,218,68], [255,138,50], [240,68,68]];
  const positive = n => Number.isFinite(n) && n > 0;
  const valid = t => Array.isArray(t) && t.length === 3 && t.every(positive) && t[0] < t[1] && t[1] < t[2];
  const band = (d, t) => d >= t[2] ? 3 : d >= t[1] ? 2 : d >= t[0] ? 1 : 0;
  const level = (d, t) => Number.isFinite(d) && d >= 0 && valid(t) ? band(d, t) : -1;

  function projection(c, metersPerPixel) {
    if (!c) return (x, y) => ({ x: x * metersPerPixel, y: y * metersPerPixel, weight: 1 });
    // 与 calibration.measure 相同的逆透视映射。雅可比绝对值正比于分母的负三次方。
    const {points: [origin], ex, ey, det, u, t, widthM, heightM} = c;
    return (x, y) => {
      x -= origin.x;
      y -= origin.y;
      const a = (x * ey.y - y * ey.x) / det, b = (ex.x * y - ex.y * x) / det;
      const inv = 1 / (1 + (u - 1) * a + (t - 1) * b);
      return {x: widthM * u * a * inv, y: heightM * t * b * inv, weight: inv * inv * inv};
    };
  }

  function build({width, height, points, region, area, calibration}) {
    if (!positive(area) || !Array.isArray(points)) return null;
    const fraction = ground.coverage(region, width, height);
    if (!fraction) return null;
    const roi = region?.vertices ? regionTools.polygon(region.vertices) :
      region || {x: 0, y: 0, w: width, h: height};
    if (calibration && !ground.measure(calibration, roi).ok) return null;
    const project = projection(calibration, Math.sqrt(area / (fraction * width * height)));
    const {x, y, w, h} = roi;
    const vertices = roi.vertices || [{x,y}, {x:x+w,y}, {x:x+w,y:y+h}, {x,y:y+h}];
    const corners = vertices.map(p => project(p.x, p.y));
    const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
    const left = Math.min(...xs), top = Math.min(...ys);
    const spanX = Math.max(...xs) - left, spanY = Math.max(...ys) - top;
    if (!positive(spanX) || !positive(spanY)) return null;

    // 地面网格通常每格 12.5 cm。限制极大场地的内存，保持整幅栅格与原图对齐。
    const step = Math.max(radius / 12, spanX / 1024, spanY / 1024);
    const cols = Math.ceil(spanX / step) + 2, rows = Math.ceil(spanY / step) + 2;
    const cellArea = new Float64Array(cols * rows), grid = new Float64Array(cols * rows);
    const longest = Math.max(width, height);
    const scale = Math.min(1024 / longest, Math.max(512 / longest, 12 / Math.min(w, h)));
    const W = Math.max(1, Math.round(width * scale)), H = Math.max(1, Math.round(height * scale));
    const dx = width / W, dy = height / H;
    const density = new Float64Array(W * H), weights = new Float64Array(W * H);
    const base = new Int32Array(W * H), fx = new Float32Array(W * H), fy = new Float32Array(W * H);
    let total = 0;
    function sample(i, p) {
      const u = (p.x - left) / step, v = (p.y - top) / step;
      const a = Math.max(0, Math.floor(u)), b = Math.max(0, Math.floor(v));
      base[i] = b * cols + a;
      fx[i] = u - a;
      fy[i] = v - b;
      weights[i] = p.weight;
      total += p.weight;
    }
    for (let r = Math.floor(y / dy); r < Math.min(H, Math.ceil((y+h) / dy)); r++) {
      const py = (r + .5) * dy;
      for (let c = Math.floor(x / dx); c < Math.min(W, Math.ceil((x+w) / dx)); c++) {
        const px = (c + .5) * dx;
        if (regionTools.contains({x:px, y:py}, roi)) sample(r * W + c, project(px, py));
      }
    }
    // 小于一个采样格的选区仍计入总量。最终叠图由原图轮廓精确裁剪。
    if (!total) {
      const p = vertices[0];
      sample(Math.min(H-1, Math.floor(p.y / dy)) * W + Math.min(W-1, Math.floor(p.x / dx)), project(p.x, p.y));
    }
    if (!positive(total)) return null;
    // 将像素面积按双线性系数分到地面网格。回采用同一组系数，积分与各核的归一化完全一致。
    for (let i = 0; i < weights.length; i++) {
      if (!weights[i]) continue;
      const k = base[i], a = fx[i], b = fy[i], m = weights[i] *= area / total;
      cellArea[k] += m * (1-a) * (1-b);
      cellArea[k+1] += m * a * (1-b);
      cellArea[k+cols] += m * (1-a) * b;
      cellArea[k+cols+1] += m * a * b;
    }
    const reach = radius / step;
    const indices = new Int32Array(27 * 27), values = new Float64Array(indices.length);
    for (const p of points) {
      if (!regionTools.contains(p, roi)) continue;
      const q = project(p.x, p.y);
      const u = (q.x - left) / step, v = (q.y - top) / step;
      let mass = 0, n = 0;
      for (let r = Math.max(0, Math.ceil(v-reach)); r <= Math.min(rows-1, v+reach); r++) {
        for (let c = Math.max(0, Math.ceil(u-reach)); c <= Math.min(cols-1, u+reach); c++) {
          const k = r * cols + c;
          if (!cellArea[k]) continue;
          const f = 1 - ((u-c)**2 + (v-r)**2) / (reach * reach);
          if (f <= 0) continue;
          indices[n] = k;
          values[n++] = f * f;
          mass += cellArea[k] * f * f;
        }
      }
      if (mass > 0) {
        for (let j = 0; j < n; j++) grid[indices[j]] += values[j] / mass;
      } else {
        // 地面采样间距超过核范围时，退化为最近的区内像素计数，避免丢人或扩散到全图。
        const c = Math.min(W-1, Math.floor(p.x / dx)), r = Math.min(H-1, Math.floor(p.y / dy));
        let nearest = r * W + c;
        if (!weights[nearest]) {
          let best = Infinity;
          for (let i = 0; i < weights.length; i++) if (weights[i]) {
            const dist = (i % W - c)**2 + (Math.floor(i / W) - r)**2;
            if (dist < best) { best = dist; nearest = i; }
          }
        }
        density[nearest] += 1 / weights[nearest];
      }
    }
    for (let i = 0; i < weights.length; i++) {
      if (!weights[i]) continue;
      const k = base[i], a = fx[i], b = fy[i];
      density[i] += (grid[k] * (1-a) + grid[k+1] * a) * (1-b) +
        (grid[k+cols] * (1-a) + grid[k+cols+1] * a) * b;
      if (!positive(weights[i]) || !Number.isFinite(density[i])) return null;
    }
    return {width: W, height: H, density, weights, area, radius};
  }

  function paint(field, limits) {
    if (!field || !valid(limits)) return null;
    const {width, height, density, weights} = field;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d'), pixels = ctx.createImageData(width, height);
    const data = pixels.data;
    for (let i = 0; i < weights.length; i++) {
      if (!weights[i]) continue;
      const d = density[i], l = band(d, limits), color = colors[l], j = i * 4;
      data[j] = color[0];
      data[j+1] = color[1];
      data[j+2] = color[2];
      data[j+3] = l ? 195 + 20 * l : 52 + 143 * Math.sqrt(d / limits[0]);
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  }

  const api = Object.freeze({build, paint, level});
  if (node) module.exports = api;
  else root.FlowRiskHeat = api;
})(globalThis);
