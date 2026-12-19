'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const file = require.resolve('../正式版/series.js');
const { analyze } = require(file);
const frame = (...pairs) => ({ width: 1000, height: 500,
  points: pairs.map(([x, y]) => ({ x, y, score: 0.9 })) });
const run = (frames, interval = 1, line = 0.5) => analyze(frames, { interval, line });
const walk = ys => ys.map(y => frame([300, y]));
const flow = (frames, interval, line) => {
  const { entered, exited } = run(frames, interval, line);
  return [entered, exited];
};
const none = [null, null];
const flat = n => Array.from({ length: n }, () => frame([500, 100]));
const counts = values => values.map(n => frame(...Array.from({ length: n }, (_, i) => [i, 50])));

assert.deepEqual(flow([]), none);
assert.deepEqual(flow(flat(1)), none);
assert.deepEqual(flow([frame(), frame()]), [0, 0]);
assert.deepEqual(flow(walk([228, 265])), [1, 0]);
assert.deepEqual(flow(walk([265, 228])), [0, 1]);
assert.deepEqual(flow(walk([228, 247, 255, 244, 251, 233])), [0, 0]);
assert.deepEqual(flow(walk([230, 261, 239, 261, 280])), [1, 0]);
assert.deepEqual(flow(walk([228, 247, 255, 244, 251, 270, 290, 252, 225])), [1, 1]);
assert.deepEqual(flow(walk([150, 175, 210]), 1, 0.4), [1, 0]);
assert.deepEqual(flow([frame([100, 230], [800, 270]), frame([800, 230], [100, 270])]), [1, 1]);
assert.deepEqual(flow([frame([100, 230], [110, 230]), frame([102, 270])]), [1, 0]);
assert.deepEqual(flow([frame([100, 230], [110, 230]), frame([105, 270])]), none);
assert.deepEqual(flow(walk([20, 450])), none);
assert.deepEqual(flow([frame([500, 230]), frame(), frame([500, 270])]), none);
assert.deepEqual(flow(walk([205, 295]), 3), [1, 0]);
assert.deepEqual(flow(walk([205, 295]), 3.01), none);
for (const interval of [0, -1, Infinity, NaN, '1']) {
  assert.deepEqual(flow(flat(2), interval), none);
}
for (const line of [1, 0, NaN]) assert.deepEqual(flow(flat(2), 1, line), none);
for (const bad of [null, { ...frame(), width: 999 }, frame([0, NaN]), frame([1001, 0])]) {
  const result = run([bad, ...flat(5)], 15);
  assert.deepEqual(result.counts, []);
  assert.equal(result.entered, null);
}
for (const interval of [1, 3, 4, 120, 3600]) {
  const values = [1, 1, 70, 1, 1];
  const result = run(counts(values), interval);
  assert.deepEqual(result.counts, values);
  assert.deepEqual(Object.keys(result).sort(), ['counts', 'entered', 'exited', 'flowNote']);
}
const demo = Array.from({ length: 31 }, (_, i) => frame(...Array.from({ length: 10 },
  (_, j) => [50 + 100 * j, 25 + 15 * i])));
const before = JSON.stringify(demo);
assert.deepEqual(flow(demo, 3), [10, 0]);
assert.deepEqual(run(demo, 3).counts, Array(31).fill(10));
assert.equal(JSON.stringify(demo), before);
const browser = {};
vm.runInNewContext(fs.readFileSync(file, 'utf8'), browser);
assert.equal(JSON.stringify(browser.Series.analyze(demo, { interval: 3 })), JSON.stringify(run(demo, 3)));
console.log('序列测试通过，已覆盖过线、歧义、抖动、缺帧、时间与尺寸边界、逐帧人数、输入不变性及双入口。');
