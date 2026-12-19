// 仅用合成坐标。运行 node tests/热力计算测试.cjs
'use strict';
const assert = require('node:assert/strict');
const {build, paint, level} = require('../正式版/risk-heat.js');
const {create} = require('../正式版/calibration.js');
const xy = (x, y) => ({x, y});
const limits = [1,2,3];
const close = (a,b,tol=1e-8) => assert(Math.abs(a-b) <= tol, a+' / '+b);
function check(options) {
  const f = build(options);
  assert(f);
  assert.equal(f.density.length, f.width * f.height);
  assert.equal(f.weights.length, f.width * f.height);
  let people = 0, area = 0;
  for (let i=0; i<f.weights.length; i++) {
    const d = f.density[i], m = f.weights[i];
    assert(Number.isFinite(d) && d >= 0 && Number.isFinite(m) && m >= 0);
    if (!m) assert.equal(d, 0);
    people += d * m;
    area += m;
  }
  close(people, options.points.length);
  close(area, options.area, options.area * 1e-9);
  return f;
}
for (const [d,l] of [[0,0],[.9999,0],[1,1],[1.99,1],[2,2],[2.999,2],[3,3],[150,3]]) {
  assert.equal(level(d, limits), l);
}
for (const t of [null, [1,2], '123', [0,2,3], [1,2,2], [1,3,2], [1,2,Infinity]]) {
  assert.equal(level(1,t), -1);
  assert.equal(paint({},t), null);
}
for (const n of [null, -1, NaN, Infinity, '2']) assert.equal(level(n,limits), -1);
const base = {width:512, height:512, area:100, points:[xy(256,256)]};
for (const area of [null, 0, -1, Infinity, '10']) assert.equal(build({...base,area}), null);
assert.equal(build({...base,region:{vertices:[xy(0,0),xy(40,50),xy(0,50),xy(40,0)]}}), null);
const center = 256*512+256;
const empty = check({...base, points:[]});
assert(empty.density.every(d => d === 0));
const one = check(base);
// 完整圆形双权核中心的解析密度为 3/(πR²)。高于支撑半径处应为零。
close(one.density[center], 3/(Math.PI*1.5**2), .003);
assert.equal(one.density[center+100], 0);
check({...base,region:{x:10,y:50,w:90,h:40},points:[xy(10,50),xy(100,90),xy(40,70)]});
check({...base,area:.0001,region:{x:8,y:5,w:.1,h:.1},points:[xy(8.05,5.05)]});
check({...base,width:12000,height:7000,area:1e9,points:[xy(0,0),xy(12000,7000),xy(6501,3007)]});
const ell = {vertices:[xy(0,0),xy(512,0),xy(512,160),xy(160,160),xy(160,512),xy(0,512)]};
const concave = check({...base,region:ell,points:[xy(0,0),xy(160,160),xy(0,512),xy(159,255)]});
assert.equal(concave.weights[center],0);
assert(concave.weights[256*512+159] > 0);

// 独立生成近端宽度是远端三倍的地面梯形。相同物理尺度应有相同的局部密度。
function project(x,y) {
  const d = 3 - y/4;
  return xy(450 + 75*(x-6)/d, 150 + 75*y/d);
}
const vertices = [project(0,0), project(12,0), project(12,8), project(0,8)];
const calibrated = {width:900, height:900, area:96, region:{vertices}, calibration:create(vertices,12,8)};
const tilted = check({...calibrated,points:[project(6,2),project(6,6)]});
function index(x,y) {
  const p = project(x,y);
  return Math.floor(p.y*tilted.height/900)*tilted.width + Math.floor(p.x*tilted.width/900);
}
close(tilted.density[index(6,2)], tilted.density[index(6,6)], .008);
close(tilted.density[index(6.75,2)], tilted.density[index(6.75,6)], .02);
assert(tilted.weights[index(6,2)] > 4*tilted.weights[index(6,6)]);
assert.equal(tilted.density[index(6,4)], 0);
check({...calibrated,points:[...vertices,...Array.from({length:1600},(_,i)=>project(i%12,i%8))]});
check({...calibrated,area:72,region:{vertices:[...vertices.slice(0,2),project(12,4),project(6,4),
  project(6,8),project(0,8)]},points:[project(0,8),project(6,4),project(6,2)]});

// 在 Node 中截取 putImageData 的原始字节，同一位置仅修改阈值即可依次变色。
global.document = {createElement() {
  return {getContext() {
    return {createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
      putImageData: image => {this.data = image.data;}};
  }};
}};
const color = (f,t,i) => Array.from(paint(f,t).data.slice(i*4,i*4+4));
const peak = one.density[center];
for (const [t,rgb] of [
  [limits, [54,155,246]], [[peak,1,2],[255,218,68]],
  [[.1,peak,2],[255,138,50]], [[.1,.2,peak],[240,68,68]]
]) assert.deepEqual(color(one,t,center).slice(0,3), rgb);
assert.equal(one.density[center],peak);
assert.equal(color(concave,limits,center)[3],0);
assert(color(empty,limits,center)[3] > 0);
console.log('通过四色分档、同场重着色、空场、边界、极小区域、大图、凹多边形、斜拍及面积和人数守恒测试。');
