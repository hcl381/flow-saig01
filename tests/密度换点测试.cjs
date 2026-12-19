'use strict';
const assert = require('node:assert/strict');
const { toPoints } = require('../正式版/density.js');

// 总数守恒：任意随机密度图，点数等于密度和四舍五入。
let seed = 7;
const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
for (let t = 0; t < 300; t++) {
  const gw = 1 + Math.floor(rand() * 40), gh = 1 + Math.floor(rand() * 30);
  const scale = [0.01, 0.2, 1, 6][t % 4];
  const grid = Float32Array.from({ length: gw * gh }, () => rand() < 0.3 ? 0 : rand() * scale);
  const { points, sum } = toPoints(grid, gw, gh, 16, 16);
  assert.equal(points.length, Math.round(sum));
  for (const p of points) assert.ok(p.x >= 0 && p.x < gw * 16 && p.y >= 0 && p.y < gh * 16);
}

// 局部守恒：左半 120 人、右半 0 人时点全部落在左半；区域计数误差不超过 2。
{
  const gw = 20, gh = 10, grid = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) for (let x = 0; x < 10; x++) grid[y * gw + x] = 1.2;
  const { points } = toPoints(grid, gw, gh, 8, 8);
  assert.equal(points.length, 120);
  assert.ok(points.every(p => p.x < 80));
  const top = points.filter(p => p.y < 40).length;
  assert.ok(Math.abs(top - 60) <= 2, String(top));
}

// 稀疏小数：0.3/格 × 100 格 = 30 人，分散而非堆在一处。
{
  const grid = new Float32Array(100).fill(0.3);
  const { points } = toPoints(grid, 10, 10, 10, 10);
  assert.equal(points.length, 30);
  const rows = new Set(points.map(p => Math.floor(p.y / 10)));
  assert.equal(rows.size, 10);
}

// 吸附真实人头：格内有检测时优先用检测坐标，多余检测不增加人数。
{
  const grid = new Float32Array([2, 0, 0, 1]);
  const heads = [{ x: 3, y: 4, score: .9 }, { x: 5, y: 5, score: .5 }, { x: 6, y: 2, score: .7 },
    { x: 15, y: 3, score: .8 }];
  const { points } = toPoints(grid, 2, 2, 10, 10, heads);
  assert.equal(points.length, 3);
  assert.deepEqual(points.filter(p => !p.estimated).map(p => [p.x, p.y]), [[3, 4], [6, 2]]);
  assert.equal(points.filter(p => p.estimated).length, 1);
  assert.ok(points.find(p => p.estimated).x >= 10 && points.find(p => p.estimated).y >= 10);
}

// 空场、负值与尺寸不符。
assert.equal(toPoints(new Float32Array(12), 4, 3, 8, 8).points.length, 0);
assert.equal(toPoints(Float32Array.from([-1, 0.4, 0.2]), 3, 1, 8, 8).points.length, 1);
assert.throws(() => toPoints(new Float32Array(5), 2, 2, 8, 8));
console.log('密度换点测试通过');

// 序列：估计点计入人数，但不参与过线匹配（估计点反向过线也不计离开）。
{
  const { analyze } = require('../正式版/series.js');
  const ys = [40, 44, 48, 56, 60];
  const frames = ys.map((y, i) => ({ width: 100, height: 100, points: [
    { x: 50, y }, { x: 20, y: 100 - y, estimated: true }, { x: 80, y: 100 - y, estimated: true }] }));
  const out = analyze(frames, { interval: 1, line: 0.5 });
  assert.deepEqual(out.counts, [3, 3, 3, 3, 3]);
  assert.equal(out.entered, 1);
  assert.equal(out.exited, 0);
}
console.log('序列估计点测试通过');
