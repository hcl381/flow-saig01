// 以已知地面尺寸独立正向投影，检验逆投影在旋转、斜拍和凹多边形上的面积。
'use strict';
const assert = require('node:assert/strict');
const {create, measure, coverage} = require('../正式版/calibration.js');
const points = a => a.map(([x, y]) => ({x, y}));
const square = points([[10, 10], [110, 10], [110, 110], [10, 110]]);
const fits = (actual, expected) => assert(Math.abs(actual-expected) < 1e-8, actual+' / '+expected);
const rect = {x:30, y:20, w:40, h:60};
const c = create(square, 10, 5);
assert(c.ok);
fits(measure(c, rect).area, 12);
fits(coverage(rect, 200, 200), 0.06);
assert.equal(coverage(null, 200, 200), 1);
assert.equal(coverage(rect, 50, 50), null);
assert.equal(coverage(rect, 0, 0), null);
assert.equal(measure(c, {x:0, y:15, w:40, h:30}).extrapolated, true);
assert.equal(measure(c, {...rect, x:2000}).ok, false);
assert.equal(measure(c, null).ok, false);
assert.equal(measure(null, rect).ok, false);
assert.equal(measure(c, {...rect, w:0}).ok, false);
for (const n of [0, -1, null, NaN, Infinity, '4']) {
  assert(!create(square, n, 8).ok && !create(square, 12, n).ok);
}
for (const p of [
  [[0,0],[10,0],[10,10]],
  [[0,0],[50,0],[50,0],[0,50]],
  [[0,0],[50,50],[0,50],[50,0]],
  [[0,0],[50,0],[5,5],[0,50]],
  [[0,0],[500,0],[500,4],[0,4]],
  [[0,0],[25,0],[50,.02],[0,50]],
  [[0,0],[50,0],[50,50],[0,NaN]]
]) assert(!create(points(p), 12, 8).ok);
const ref = create(points([[350,215],[1250,215],[1480,910],[120,910]]), 12, 8);
assert(ref.ok);
assert(!measure(ref, {...rect, y:-1200}).ok);
const ground = [[0,0],[12,0],[12,8],[0,8]];
const ell = [[3,2],[6,2],[6,4],[9,4],[9,7],[3,7]];
fits(coverage({vertices:points(ell)},12,8), .25);
let n = 0;
for (const a of [-.3, -.1, 0, .1, .3]) for (const b of [-.3, -.1, 0, .1, .3]) {
  for (let i = 0; i < 12; i++) {
    const s = Math.sin(i*Math.PI/6), t = Math.cos(i*Math.PI/6);
    function project([x,y]) {
      const d = 1 + a*x/12 + b*y/8;
      return {x:1100+(t*x*42 - s*y*36)/d, y:1200+(s*x*42+t*y*36)/d};
    }
    for (const reverse of [true,false]) {
      const vertices = ground.map(project);
      if (reverse) vertices.reverse();
      const m = create(vertices, 12, 8);
      assert(m.ok, m.error);
      fits(measure(m, {vertices}).area, 96);
      const region = ell.map(project);
      const result = measure(m, {vertices:region});
      assert(result.ok && !result.extrapolated);
      fits(result.area, 24);
      fits(measure(m, {vertices:region.reverse()}).area, 24);
      n++;
    }
  }
}
console.log('通过', n, '组正反向透视标定，以及退化、越界、地平线、占比和选区校验。');
