// 仅适用于固定机位、同一地面平面。参考矩形和选区均用原图像素坐标。
(function (root) {
  'use strict';
  const region = typeof module !== 'undefined' && module.exports ? require('./region.js') : root.FlowRegion;
  const fail = error => ({ ok: false, error });
  const positive = n => Number.isFinite(n) && n > 0;
  const delta = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
  const cross = (a, b) => a.x * b.y - a.y * b.x;

  function outline(roi) {
    if (!roi) return null;
    if (roi.vertices !== undefined) return region.polygon(roi.vertices)?.vertices || null;
    const { x, y, w, h } = roi;
    if (![x, y].every(Number.isFinite) || !positive(w) || !positive(h) ||
        ![x + w, y + h].every(Number.isFinite)) return null;
    return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  }

  function areaOf(points) {
    // 鞋带公式先平移到首点，降低离原点较远的小选区的消减误差。
    let twice = 0;
    for (let i = 1; i + 1 < points.length; i++) {
      twice += cross(delta(points[i], points[0]), delta(points[i + 1], points[0]));
    }
    return Math.abs(twice) / 2;
  }

  function coverage(roi, width, height) {
    if (!positive(width) || !positive(height) || !positive(width * height)) return null;
    if (roi == null) return 1;
    const pts = outline(roi);
    const eps = 32 * Number.EPSILON * Math.max(width, height);
    if (!pts || pts.some(p => p.x < -eps || p.y < -eps || p.x > width + eps || p.y > height + eps)) return null;
    const fraction = areaOf(pts) / (width * height);
    return positive(fraction) ? Math.min(1, fraction) : null;
  }

  function create(points, widthM, heightM) {
    if (!positive(widthM) || !positive(heightM) || !positive(widthM * heightM)) return fail('请填写两条相邻边的有效长度（米）。');
    if (!Array.isArray(points) || points.length !== 4) return fail('请沿地面矩形的轮廓依次点选四角。');
    const ref = region.polygon(points);
    if (!ref) return fail('参考点重复、交叉或共线，请沿矩形轮廓依次点选四角。');
    const v = ref.vertices, span = Math.max(ref.w, ref.h);
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = v[i], b = v[(i + 1) % 4], c = v[(i + 2) % 4];
      const det = cross(delta(b, a), delta(c, a));
      if (sign && sign * det < 0) return fail('参考四边形不能有凹角，请按顺时针或逆时针重选。');
      sign = Math.sign(det);
      const altitude = Math.abs(det) / Math.hypot(c.x - a.x, c.y - a.y);
      if (!Number.isFinite(altitude) || altitude < Math.max(3, span * 0.01)) {
        return fail('参考过小、过窄或三点接近共线，请选择更大、更清晰的地面矩形。');
      }
    }

    // 以 1→2、1→4 为图像基向量。第 3 点的基坐标为 (a,b)，
    // 用 (u*x,t*y,1+(u-1)*x+(t-1)*y) 将四角投影到单位正方形。
    const ex = delta(v[1], v[0]), ey = delta(v[3], v[0]), diag = delta(v[2], v[0]);
    const det = cross(ex, ey);
    const a = cross(diag, ey) / det, b = cross(ex, diag) / det;
    const d = a + b - 1, u = d / a, t = d / b;
    const minD = Math.min(1, u, t, d), maxD = Math.max(1, u, t, d);
    if (!positive(minD) || !positive(maxD) || maxD > 20 * minD) {
      return fail('参考透视过强，无法可靠标定。请选择远近差异较小的矩形。');
    }
    return { ok: true, points: v, widthM, heightM, ex, ey, det, u, t, minD };
  }

  function measure(calibration, roi) {
    if (!calibration?.ok) return fail(calibration?.error || '请先标定地面矩形。');
    const points = outline(roi);
    if (!points) return fail('请先画出完整且不自交的地面选区。');
    const { points: ref, ex, ey, det, u, t, minD, widthM, heightM } = calibration;
    if (!ref?.[0] || !ex || !ey || !Number.isFinite(det) || ![u, t, minD, widthM, heightM].every(positive)) {
      return fail('标定数据无效，请重新标定。');
    }
    const mapped = [];
    let extrapolated = false;
    for (const p of points) {
      const diff = delta(p, ref[0]);
      const x = cross(diff, ey) / det, y = cross(ex, diff) / det;
      // 分母是线性函数，只需检查所有顶点，凹多边形内部也不会跨越地平线。
      const denom = 1 + (u - 1) * x + (t - 1) * y;
      if (!Number.isFinite(denom) || denom < minD / 4) {
        return fail('选区接近或跨越地平线，无法可靠测量。请缩小选区或重新标定。');
      }
      const s = u * x / denom, r = t * y / denom;
      if (![s, r].every(n => Number.isFinite(n) && n >= -10 && n <= 11)) {
        return fail('选区离参考矩形过远，请在选区附近重新标定。');
      }
      if (Math.min(s, r) < -1e-9 || Math.max(s, r) > 1 + 1e-9) extrapolated = true;
      mapped.push({ x: s, y: r });
    }
    const area = areaOf(mapped) * (widthM * heightM);
    if (!positive(area)) return fail('面积无效，请核对选区和参考尺寸。');
    return { ok: true, area, extrapolated };
  }

  const api = Object.freeze({ create, measure, coverage });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FlowCalibration = api;
})(globalThis);
