'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const file = name => require.resolve('../正式版/' + name + '.js');
const { polygon, contains, normalize, map } = require(file('region'));
const { analyze } = require(file('series'));
const points = (...pairs) => pairs.map(([x, y]) => ({ x, y }));
const frame = (...pairs) => ({ width: 1000, height: 500, points: points(...pairs) });
const vertices = points([100, 50], [600, 50], [600, 200], [350, 200], [350, 450], [100, 450]);
const roi = polygon(vertices);
assert.deepEqual(roi, { x: 100, y: 50, w: 500, h: 400, vertices });
assert.notEqual(roi.vertices[0], vertices[0]);
for (const shape of [roi, polygon([...vertices].reverse())]) {
  for (const p of [...vertices, ...points([300, 300], [350, 300], [500, 200], [200, 200])]) {
    assert.equal(contains(p, shape), true);
  }
  for (const p of points([99, 300], [350.0001, 300], [500, 201], [600, 450])) {
    assert.equal(contains(p, shape), false);
  }
}
const rect = { x: 100, y: 50, w: 500, h: 400 };
assert.equal(contains({ x: 600, y: 450 }, rect), true);
assert.equal(contains({ x: 600, y: 451 }, rect), false);
assert.equal(contains({ x: 0, y: 0 }, null), true);
for (const bad of [
  null, [], [null, {}, {}], points([1, 1], [1, 5]), points([1, 1], [3, 3], [5, 5]),
  points([0, 0], [4, 0], [4, NaN]), [...vertices, vertices[0]],
  points([0, 0], [1, 1], [1, 1], [2, 0]), points([0, 0], [5, 5], [0, 5], [3, 0]),
  points([0, 0], [4, 0], [2, 0], [2, 4]), points([0, 0], [4, 0], [4, 4], [2, 0], [0, 4]),
  points([0, 0], [3, 3], [4, 0], [3, 5], [3, 3], [0, 4])
]) assert.equal(polygon(bad), null);
const tri = polygon(points([0, 0], [1, 0], [2, 0], [0, 2]));
assert.equal(contains({ x: 0.7, y: 1.3 }, tri), true);
assert.equal(contains({ x: 0.7, y: 1.301 }, tri), false);
for (const shape of [null, rect, roi]) {
  const scaled = normalize(shape, 1000, 500);
  const restored = map(scaled, 1000, 500);
  if (!shape) assert.equal(restored, null);
  else {
    for (const key of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(restored[key] - shape[key]) < 1e-10);
    shape.vertices?.forEach((v, i) => {
      const p = restored.vertices[i];
      assert.ok(Math.hypot(p.x - v.x, p.y - v.y) < 1e-10);
      assert.equal(contains(v, restored), true);
    });
  }
  assert.equal(contains({ x: 700, y: 900 }, map(scaled, 2000, 1000)), true);
}
assert.throws(() => normalize(roi, 0, 100), RangeError);

const run = (frames, area = roi, interval = 1) => analyze(frames, { roi: area, interval });
const frames = Array.from({ length: 5 }, (_, i) => frame([350, 220], [250, 260],
  ...Array.from({ length: i + 1 }, (_, j) => [400 + j * 20, 410])));
const snapshot = JSON.stringify(frames);
assert.deepEqual(run(frames, roi, 15).counts, [2, 2, 2, 2, 2]);
assert.deepEqual(run(frames, roi, NaN).counts, [2, 2, 2, 2, 2]);
assert.deepEqual(run(frames, rect, 15).counts, [3, 4, 5, 6, 7]);
assert.deepEqual(run(frames, rect, 15).counts, run(frames, null, 15).counts);
assert.equal(JSON.stringify(frames), snapshot);
const walk = (...pairs) => pairs.map(pair => frame(pair));
const strip = { x: 345, y: 245, w: 5, h: 10 };
const pass = walk([330, 230], [370, 270]);
assert.deepEqual(run(pass, strip).counts, [0, 0]);
assert.equal(run(pass, strip).entered, 1);
assert.equal(run(pass).entered, 1);
assert.equal(run([...pass].reverse()).exited, 1);
assert.equal(run(walk([330, 230], [371, 270])).entered, 0);
assert.equal(run(walk([420, 230], [420, 270])).entered, 0);
// 交点在防抖带内先出现，最后一对点的延长线不代表过线位置。
assert.equal(run(walk([330, 230], [348, 250], [400, 255], [450, 270]), strip).entered, 1);
assert.equal(run(walk([410, 230], [410, 255], [348, 270]), strip).entered, 0);
assert.equal(run(walk([330, 230], [348, 250], [370, 245], [380, 270]), strip).entered, 0);
const browser = {};
const load = name => vm.runInNewContext(fs.readFileSync(file(name), 'utf8'), browser);
load('region');
load('series');
assert.equal(browser.Series.analyze(pass, { interval: 1, roi }).entered, 1);

// 在隔离的 DOM 和模型替身上执行完整复核流程，核对裁片缩放、选区和所有请求字段。
async function review() {
  const nodes = {}, requests = [], model = 'test-model';
  let patch;
  const node = () => ({
    classList: { toggle() {} }, append() {}, replaceChildren() {},
    querySelector: key => nodes[key] ??= node(),
    getContext: () => ({ drawImage(image, x, y, w, h, dx, dy, width, height) {
      // 裁片按整图密度推理的缩放比例（长边 2048）缩小，5000 像素原图的 3100 裁片缩至 1270。
      assert.deepEqual([x, y, dx, dy, width, height], [200, 200, 0, 0, 1270, 1270]);
      assert.ok(w >= 3100 && w <= 3101 && w === h);
      patch = { x, y, w, h, width, height };
    } }),
    toBlob: cb => cb(new Blob())
  });
  const area = polygon(points([500, 500], [3000, 500], [3000, 1400], [1400, 1400], [1400, 3000], [500, 3000]));
  const raw = points([600, 600], [2900, 2900]);
  const corrected = [...raw, { x: 1400, y: 2500, uncertain: true }];
  raw[1].uncertain = true;
  const input = { revision: 1, name: 'private.jpg', image: {}, width: 5000, height: 5000,
    raw, points: corrected, roi: area, quality: 'fast', area: 20, frameCount: 1, thresholds: [1, 2, 3] };
  const actions = ['recount', 'inspect', 'density', 'finish'];
  Object.assign(browser, {
    window: browser, document: { getElementById: node, createElement: node }, addEventListener() {},
    AbortController, setTimeout, clearTimeout, setInterval, clearInterval, URL, Image: class { decode() {} },
    FlowReview: { snapshot: () => input }, confirm: () => true,
    Vision: { detect(image, quality) {
      if (image === input.image) {
        assert.equal(quality, 'detail');
        return { points: corrected };
      }
      const { x, y, w, h, width, height } = patch;
      return { width, height, points: [...corrected, { x: 400, y: 400 }]
        .map(p => ({ x: (p.x - x) * width / w, y: (p.y - y) * height / h })) };
    } },
    fetch(path, init) {
      if (path === '/api/agent/status') return { ok: true, json: () => ({ available: true, local: false, model }) };
      assert.equal(path, '/api/agent/step');
      requests.push(JSON.parse(init.body));
      return { ok: true, json: () => ({ action: actions.shift(), reason: '请人工复核', model }) };
    }
  });
  load('agent');
  await new Promise(resolve => setImmediate(resolve));
  await nodes['#ar-start'].onclick();
  assert.ok(browser.AgentReview.report().includes('复核已完成'), browser.AgentReview.report());
  const summary = { raw: 1, corrected: 2, doubts: 1, region: true, area: 20,
    thresholds: [1, 2, 3], quality: 'fast', frames: 1 };
  const history = [{ tool: 'recount', before: 1, after: 2 }, { tool: 'inspect', before: 1, after: 2 },
    { tool: 'density', density: 0.1, level: 0, margin: 0.9 }];
  assert.deepEqual(requests, [0, 1, 2, 3].map(n => ({ summary, history: history.slice(0, n) })));
}
review().then(() => console.log('区域测试通过，已覆盖多边形、映射、序列、过线交点、复核计数和请求字段。'))
  .catch(error => { console.error(error); process.exitCode = 1; });
