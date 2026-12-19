// 每个专用线程保留已预热的单线程会话（人头检测和密度估计各一个）。模型和 WASM 由页面统一读取。
'use strict';
importScripts('./ort.min.js');
const sessions = {};
async function predict(key, pixels, dims) {
  const session = sessions[key];
  const input = new ort.Tensor('float32', pixels, dims);
  const outputs = await session.run({[session.inputNames[0]]:input});
  const out = outputs[session.outputNames[0]];
  return {data: out.data, dims: out.dims};
}
self.onmessage = async ({data}) => {
  try {
    if (data.models) {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = new URL('.', self.location.href).href;
      ort.env.wasm.wasmBinary = data.wasm;
      for (const [key, weights] of Object.entries(data.models)) {
        sessions[key] = await ort.InferenceSession.create(weights, {executionProviders:['wasm']});
      }
      if (sessions.head) await predict('head', new Float32Array(3*640*640).fill(114/255), [1,3,640,640]);
      for (const key of Object.keys(sessions)) if (key !== 'head')
        await predict(key, new Float32Array(3*256*256).fill(.5), [1,3,256,256]);
      self.postMessage(true);
    } else {
      const output = await predict(data.key, data.pixels, data.dims);
      self.postMessage(output, [output.data.buffer]);
    }
  } catch {
    self.postMessage(null);
  }
};
