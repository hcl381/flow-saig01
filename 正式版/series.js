(function (root) {
  'use strict';
  const region = typeof module !== 'undefined' && module.exports ? require('./region.js') : root.FlowRegion;

  // 只保留相邻帧的坐标和运动方向，断轨后重新开始，不跨缺失帧拼接。
  function crossings(frames, interval, line, roi) {
    const radius = Math.min(0.18, 0.06 + 0.04 * interval);
    let tracks = [], entered = 0, exited = 0, matched = 0;
    for (const [index, { points, width, height }] of frames.entries()) {
      const next = points.map(p => {
        const x = p.x / width, y = p.y / height;
        const side = Math.abs(y - line) <= 0.015 ? 0 : Math.sign(y - line);
        return { x, y, side, dx: 0, dy: 0, lastCross: -Infinity };
      });
      // 双向最近邻必须互选，等距离歧义时保守放弃，防止一人被重复匹配。
      const forward = [], backward = [];
      function offer(list, i, j, distance) {
        const best = list[i];
        if (!best || distance < best.distance - 1e-10) list[i] = { j, distance };
        else if (Math.abs(distance - best.distance) <= 1e-10) best.j = -1;
      }
      tracks.forEach((p, i) => {
        next.forEach((q, j) => {
          const dx = q.x - p.x, dy = q.y - p.y;
          if (dx * dx + dy * dy > radius * radius + 1e-10) return;
          const d = (dx - p.dx) ** 2 + (dy - p.dy) ** 2;
          offer(forward, i, j, d);
          offer(backward, j, i, d);
        });
      });
      forward.forEach(({ j }, i) => {
        if (j < 0 || backward[j].j !== i) return;
        matched++;
        const p = tracks[i], q = next[j];
        q.dx = (q.x - p.x) * 0.75;
        q.dy = (q.y - p.y) * 0.75;
        q.lastCross = p.lastCross;
        // 在全图匹配。轨迹穿过线后可能还在防抖区内，保存实际交点直至确认方向。
        if (roi && p.side && (q.y - line) * p.side <= 0) {
          q.crossX = (p.y - line) * p.side > 0
            ? p.x + (q.x - p.x) * (line - p.y) / (q.y - p.y)
            : p.crossX;
        }
        if (!q.side) q.side = p.side;
        if (q.side * p.side === -1) {
          // 刚过线即在近线区反向跳动时，保留原方向，等其走远或持续越线。
          if ((index - p.lastCross) * interval <= 2 && Math.abs(q.y - line) < 0.04) {
            q.side = p.side;
            return;
          }
          q.lastCross = index;
          if (roi && !region.contains({ x: q.crossX * width, y: line * height }, roi)) return;
          if (q.side > 0) entered++;
          else exited++;
        }
      });
      tracks = next;
    }
    if (!matched && frames.some(f => f.points.length)) {
      return { flowNote: '相邻图无可靠匹配，无法估计过线人次。请核对机位和间隔。' };
    }
    const scope = roi ? '仅统计交点落在选区内或边界上的人次。' : '';
    return { entered, exited, flowNote: scope + '仅限同一固定机位。向下进、向上出，按过线人次估计，遮挡和交错会漏计或误配。' };
  }

  function analyze(frames, options = {}) {
    const out = { entered: null, exited: null, counts: [] };
    const reject = reason => ({ ...out, flowNote: reason });
    if (!Array.isArray(frames) || frames.length < 2) return reject('请提供同一固定机位的等间隔多张图片，单图无法估计过线人次。');
    const { interval, line = 0.5, roi = null } = options || {};
    const { width, height } = frames[0] || {};
    if (![width, height].every(v => Number.isFinite(v) && v > 0) ||
        frames.some(f => !f || f.width !== width || f.height !== height)) {
      return reject('请确保所有图片尺寸一致，且机位与视角固定。');
    }
    if (frames.some(f => !Array.isArray(f.points) || f.points.some(p =>
      !p || !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
      p.x < 0 || p.x > width || p.y < 0 || p.y > height))) return reject('点位缺失或超出原图，请复核后重试。');

    out.counts = frames.map(({ points }) => roi ? points.filter(p => region.contains(p, roi)).length : points.length);
    if (!Number.isFinite(interval) || interval <= 0) return reject('请填写有效的拍摄间隔（秒）。');
    if (interval > 3) out.flowNote = '拍摄间隔超过 3 秒，暂停过线统计。';
    else if (!Number.isFinite(line) || line <= 0.015 || line >= 0.985) out.flowNote = '请将过线位置设在画面内部，远离上下边缘。';
    // 密度估计点按格排布，无法跟踪个人。过线只匹配检测到的人头和人工补点。
    else Object.assign(out, crossings(frames.map(f => ({ ...f, points: f.points.filter(p => !p.estimated) })), interval, line, roi));
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { analyze };
  else root.Series = { analyze };
})(globalThis);
