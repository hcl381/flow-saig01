// 把密度图换成整数个估计点，沿用页面按点计数、划区、热力和人工修正的逻辑。
(function (root) {
  'use strict';
  // R2 低差异序列，在格内均匀铺点且结果可复现。
  const A1 = 0.7548776662466927, A2 = 0.5698402909980532;

  // grid 为行优先密度（人/格），gw×gh 格，每格覆盖原图 cellW×cellH 像素。
  // heads 为检测到的人头中心 {x,y,score}，能对上的估计点会吸附到真实人头。
  function toPoints(grid, gw, gh, cellW, cellH, heads = []) {
    if (!(gw > 0 && gh > 0 && grid.length === gw * gh)) throw Error('密度图尺寸不符');
    let sum = 0;
    for (const v of grid) if (v > 0) sum += v;
    const target = Math.round(sum);
    // 蛇形 Floyd–Steinberg 误差扩散：总数守恒，局部分布贴近密度。
    const err = Float64Array.from(grid, v => v > 0 ? v : 0), k = new Int32Array(gw * gh);
    let placed = 0;
    for (let y = 0; y < gh; y++) {
      const ltr = y % 2 === 0;
      for (let s = 0; s < gw; s++) {
        const x = ltr ? s : gw - 1 - s, i = y * gw + x, v = err[i];
        const n = Math.max(0, Math.round(v));
        k[i] = n; placed += n;
        const e = v - n, dx = ltr ? 1 : -1;
        const spread = (xx, yy, w) => {
          if (xx >= 0 && xx < gw && yy < gh) err[yy * gw + xx] += e * w;
        };
        spread(x + dx, y, 7 / 16); spread(x - dx, y + 1, 3 / 16);
        spread(x, y + 1, 5 / 16); spread(x + dx, y + 1, 1 / 16);
      }
    }
    // 边缘误差丢失时按剩余量最大的格补齐或扣减，保证点数等于四舍五入后的总数。
    if (placed !== target) {
      const order = Array.from(grid.keys()).sort((a, b) =>
        placed < target ? (grid[b] - k[b]) - (grid[a] - k[a]) : (k[b] - grid[b]) - (k[a] - grid[a]));
      for (let j = 0; placed !== target && j < order.length * 4; j++) {
        const i = order[j % order.length];
        if (placed < target) { k[i]++; placed++; }
        else if (k[i] > 0) { k[i]--; placed--; }
      }
    }
    const byCell = new Map();
    for (const h of heads) {
      const cx = Math.floor(h.x / cellW), cy = Math.floor(h.y / cellH);
      if (cx < 0 || cy < 0 || cx >= gw || cy >= gh) continue;
      const i = cy * gw + cx;
      if (!byCell.has(i)) byCell.set(i, []);
      byCell.get(i).push(h);
    }
    const points = [];
    for (let i = 0; i < k.length; i++) {
      if (!k[i]) continue;
      const cx = i % gw, cy = (i - cx) / gw;
      const found = (byCell.get(i) || []).sort((a, b) => b.score - a.score).slice(0, k[i]);
      // 吸附到的人头沿用检测的疑点标记（低置信或分块分歧），便于人工复核。
      for (const h of found) points.push({ x: h.x, y: h.y, score: h.score, uncertain: !!h.uncertain });
      // 每格起点不同，避免相邻格排出相同图案。
      const seed = ((i * 2654435761) >>> 0) / 4294967296;
      for (let n = found.length; n < k[i]; n++) {
        const u = (seed + (n + 1) * A1) % 1, v = (seed * 7.31 + (n + 1) * A2) % 1;
        points.push({ x: (cx + 0.05 + 0.9 * u) * cellW, y: (cy + 0.05 + 0.9 * v) * cellH,
          estimated: true, uncertain: false });
      }
    }
    return { points, sum };
  }

  const api = { toPoints };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FlowDensity = Object.freeze(api);
})(typeof self !== 'undefined' ? self : this);
