// ZIP 密度计数与 YOLO 人头定位，所有像素及本地权重只在当前页面内存中处理。
(() => {
  'use strict';
  const base = new URL('.', document.currentScript.src);
  const SIZE = 640, AREA = SIZE * SIZE, N = 8400;
  const CONF = .15, TILE_CONF = .11, NMS = .50;
  // 人数由 ZIP-T 密度模型估计（MIT，UCF-QNRF 训练权重）。开发集比较后选单模型，不按人数分流。
  const DENSITY = Object.freeze({
    files: {dense: 'zip-dense.onnx'}, maxSide: 2048, align: 32, overlap: 64, minSide: 224, maxAspect: 8
  });
  const SIZES = {'head.onnx':12265630, 'ort-wasm-simd-threaded.wasm':11210254,
    'zip-dense.onnx':34597753};
  let active = null, pending = null, queue = Promise.resolve(), wasm, builtin, densityBytes;

  async function read(name) {
    const expected = SIZES[name];
    // 两个文件分别保留在途及已完成的下载。另一项失败后手动重试也无需重传。
    const downloads = read.downloads ??= new Map();
    if (downloads.has(name)) return downloads.get(name);
    const task = (async () => {
      for (let attempt=0; attempt<3; attempt++) {
        if (attempt) await new Promise(resolve => setTimeout(resolve, 350*attempt));
        let response;
        try {
          response = await fetch(new URL(name,base), {
            mode:'same-origin',redirect:'error',cache:attempt?'reload':'default'
          });
          if (response.ok) {
            const bytes = new Uint8Array(await response.arrayBuffer());
            if (bytes.byteLength===expected) return bytes;
          } else {
            response.body?.cancel().catch(()=>{});
            if (response.status<500 || response.status>=600) break;
          }
        } catch (error) {
          if (!(error instanceof TypeError || error.name==='NetworkError')) throw error;
        }
      }
      throw Error('静态资源下载失败或文件不完整');
    })();
    downloads.set(name,task);
    try { return await task; }
    catch (error) { downloads.delete(name); throw error; }
  }

  // 每个线程同时只处理一个任务。超时或异常则废弃这一批分块，避免半张图被统计。
  function invoke(worker, data) {
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => finish(null), 15000);
      function finish(value) {
        clearTimeout(timer);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        if (value) resolve(value);
        else reject(Error('分块线程不可用'));
      }
      worker.onerror = worker.onmessageerror = () => finish(null);
      worker.onmessage = event => finish(event.data);
      const buffer = data.buffer || data.pixels?.buffer;
      worker.postMessage(data, buffer ? [buffer] : []);
    });
  }

  async function prepare(weights) {
    const cores = navigator.hardwareConcurrency || 1;
    const ram = navigator.deviceMemory || 4;
    if (!window.Worker || cores < 4 || ram < 4 || weights.length > 32*1024*1024) return [];
    const workers = [];
    try {
      const slots = cores >= 8 && ram >= 8 ? 4 : 2;
      for (let i=0; i<slots; i++) workers.push(new Worker(new URL('vision-worker.js',base)));
      // 结构化克隆会为每个线程复制一份权重，原数组留在页面供下次重建。
      await Promise.all(workers.map(worker => invoke(worker,{models:{head:weights,...densityBytes},wasm})));
      return workers;
    } catch {
      workers.forEach(worker => worker.terminate());
      return [];
    }
  }

  // 预热、替换权重及推理串行执行，避免释放仍在推理的会话。
  function schedule(fn) {
    const task = queue.then(fn);
    queue = task.catch(() => {});
    return task;
  }

  async function run(session, pixels) {
    const input = new ort.Tensor('float32', pixels, [1, 3, SIZE, SIZE]);
    const output = await session.run({[session.inputNames[0]]: input});
    const tensor = output[session.outputNames[0]];
    if (tensor.type !== 'float32' || tensor.dims.join(',') !== '1,5,8400')
      throw Error('模型输出格式不符');
    return tensor.data;
  }

  async function install(file) {
    if (!window.ort) throw Error('推理组件未载入，请刷新页面。');
    if (file && (!file.size || file.size > 128 * 1024 * 1024))
      throw Error('请选择非空且不超过 128 MiB 的 ONNX 模型。');
    ort.env.wasm.wasmPaths = base.href;
    ort.env.wasm.numThreads = 1;
    let session, source, zips = active?.zips, densityOk = !!zips;
    try {
      [wasm,source] = await Promise.all([
        wasm || read('ort-wasm-simd-threaded.wasm'),
        file ? file.arrayBuffer().then(b=>new Uint8Array(b)) : builtin || read('head.onnx'),
        densityBytes || Promise.all(Object.entries(DENSITY.files).map(async ([key,name]) => [key, await read(name)]))
          .then(list => { densityBytes = Object.fromEntries(list); })
      ]);
      ort.env.wasm.wasmBinary = wasm;
      if (!zips) {
        zips = {};
        for (const [key,bytes] of Object.entries(densityBytes))
          zips[key] = await ort.InferenceSession.create(bytes, {executionProviders: ['wasm']});
        densityOk = true;
      }
      session = await ort.InferenceSession.create(source, {executionProviders: ['wasm']});
      if (session.inputNames.length !== 1 || session.outputNames.length !== 1)
        throw Error('模型输入输出数量不符');
      const data = await run(session, new Float32Array(AREA * 3).fill(114 / 255));
      // WASM SIMD 下 sigmoid 可能在概率边界产生约 1e-7 的舍入误差。
      if (!data.every(Number.isFinite) || data.subarray(4 * N).some(s => s < -1e-6 || s > 1+1e-6))
        throw Error('模型输出异常');
    } catch {
      if (session) await session.release().catch(() => {});
      if (zips && zips !== active?.zips)
        await Promise.all(Object.values(zips).map(z => z.release().catch(() => {})));
      if (!densityOk) throw Error('计数模型加载失败，请检查网络及浏览器的 WebAssembly 支持后重试。');
      throw Error(file ? '模型验证失败。请选择单类人头 ONNX，输入 1×3×640×640，输出 1×5×8400。'
        : '内置模型加载失败，请检查网络及浏览器的 WebAssembly 支持后重试。');
    }
    const previous = active;
    if (!file) builtin = source;
    if (previous) {
      previous.workers.forEach(worker => worker.terminate());
      await previous.session.release().catch(() => {});
    }
    const workers = await prepare(source);
    active = {session, zips, workers, local: !!file,
      name: 'ZIP 密度计数 + ' + (file ? file.name : 'YOLOv8n 人头定位')};
    return active.name;
  }

  function ready() {
    if (!pending) pending = schedule(() => active ? active.name : install())
      .finally(() => { pending = null; });
    return pending;
  }

  // 密度图：按原分辨率（长边不超过 maxSide）推理，尺寸对齐 32。线程足够时切 2×2 块并行，
  // 每块向外多取 overlap 像素作上下文，拼接时只保留各块核心区的格子。
  async function densityMap(key, image, flip, canvas) {
    const W = image.naturalWidth, H = image.naturalHeight, A = DENSITY.align;
    if (Math.max(W, H) / Math.min(W, H) > DENSITY.maxAspect) throw Error('图片过于狭长，请裁剪到长宽比 8:1 以内。');
    let r = Math.min(1, DENSITY.maxSide / Math.max(W, H));
    r = Math.max(r, DENSITY.minSide / Math.min(W, H));
    const w = Math.max(A, Math.round(W * r / A) * A), h = Math.max(A, Math.round(H * r / A) * A);
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    ctx.setTransform(flip ? -1 : 1, 0, 0, 1, flip ? w : 0, 0);
    ctx.drawImage(image, 0, 0, w, h);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const workers = active.workers;
    // 分块只取决于图片尺寸，与有没有线程无关，保证不同设备人数一致。
    const split = w * h > 640 * 480 ? 2 : 1;
    const cut = (n, i) => i === 0 ? 0 : i === split ? n : Math.round(n * i / split / A) * A;
    const jobs = [];
    for (let ty = 0; ty < split; ty++) for (let tx = 0; tx < split; tx++) {
      const cx0 = cut(w, tx), cx1 = cut(w, tx + 1), cy0 = cut(h, ty), cy1 = cut(h, ty + 1);
      const pad = DENSITY.overlap;
      const x0 = Math.max(0, cx0 - pad), x1 = Math.min(w, cx1 + pad);
      const y0 = Math.max(0, cy0 - pad), y1 = Math.min(h, cy1 + pad);
      jobs.push({cx0, cx1, cy0, cy1, x0, x1, y0, y1});
    }
    const pixelsOf = ({x0, x1, y0, y1}) => {
      const tw = x1 - x0, th = y1 - y0, area = tw * th, px = new Float32Array(3 * area);
      for (let y = 0; y < th; y++) {
        let j = ((y + y0) * w + x0) * 4, i = y * tw;
        for (let x = 0; x < tw; x++, i++, j += 4) {
          px[i] = rgba[j] / 255; px[i + area] = rgba[j + 1] / 255; px[i + 2 * area] = rgba[j + 2] / 255;
        }
      }
      return px;
    };
    const runJob = async (job, worker) => {
      const pixels = pixelsOf(job), dims = [1, 3, job.y1 - job.y0, job.x1 - job.x0];
      if (worker) return invoke(worker, {key, pixels, dims});
      const session = active.zips[key];
      const out = await session.run({[session.inputNames[0]]: new ort.Tensor('float32', pixels, dims)});
      const t = out[session.outputNames[0]];
      return {data: t.data, dims: t.dims};
    };
    let results;
    if (split > 1 && workers.length) {
      results = [];
      let next = 0;
      try {
        await Promise.all(workers.slice(0, jobs.length).map(async worker => {
          while (next < jobs.length) { const i = next++; results[i] = await runJob(jobs[i], worker); }
        }));
      } catch {
        // 线程异常时整批作废，回退为当前页面单块推理，避免半张图被统计。
        next = jobs.length;
        active.workers.forEach(worker => worker.terminate());
        active.workers = [];
        return densityMap(key, image, flip, canvas);
      }
    } else {
      results = [];
      for (const job of jobs) results.push(await runJob(job, null));
    }
    const block = (jobs[0].y1 - jobs[0].y0) / results[0].dims[2];
    if (!(block > 0 && Number.isInteger(block) && A % block === 0)) throw Error('密度模型输出格式不符');
    const gw = w / block, gh = h / block, grid = new Float32Array(gw * gh);
    jobs.forEach((job, n) => {
      const {data, dims} = results[n], ow = dims[3];
      if (dims[2] * block !== job.y1 - job.y0 || ow * block !== job.x1 - job.x0) throw Error('密度模型输出格式不符');
      for (let gy = job.cy0 / block; gy < job.cy1 / block; gy++)
        for (let gx = job.cx0 / block; gx < job.cx1 / block; gx++) {
          const v = data[(gy - job.y0 / block) * ow + (gx - job.x0 / block)];
          if (!Number.isFinite(v)) throw Error('密度模型输出异常');
          grid[gy * gw + (flip ? gw - 1 - gx : gx)] = v;
        }
    });
    let sum = 0;
    for (const v of grid) sum += v;
    return {grid, gw, gh, cellW: W / gw, cellH: H / gh, sum};
  }

  // 精细模式对水平翻转图独立再估一次（开发集准确率与原图相当），供切换模式复算比对，并多分块补全人头标记。
  async function estimate(image, canvas, flip = false) {
    const t = performance.now(), result = await densityMap('dense', image, flip, canvas);
    return {...result, model: 'dense', stages: {dense: Math.round(performance.now() - t)}};
  }

  function iou(a, b) {
    const w = Math.min(a.x + a.w/2, b.x + b.w/2) - Math.max(a.x - a.w/2, b.x - b.w/2);
    const h = Math.min(a.y + a.h/2, b.y + b.h/2) - Math.max(a.y - a.h/2, b.y - b.h/2);
    if (w <= 0 || h <= 0) return 0;
    return w*h / (a.w*a.h + b.w*b.h - w*h);
  }

  function suppress(boxes, threshold = NMS) {
    const kept = [];
    for (const box of boxes.sort((a,b) => b.score - a.score))
      if (!kept.some(other => iou(box, other) > threshold)) kept.push(box);
    return kept;
  }

  async function detect(image, mode = 'fast') {
    const width = image.naturalWidth, height = image.naturalHeight;
    if (!width || !height || !image.complete) throw Error('图片尚未解码完成。');
    if (!active) await install();
    const start = performance.now();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext('2d', {willReadFrequently:true});
    async function scan(left, top, w, h, cutoff, worker) {
      const pixels = new Float32Array(AREA * 3);
      const ratio = SIZE / Math.max(w,h);
      const dw = Math.max(1, Math.round(w*ratio)), dh = Math.max(1, Math.round(h*ratio));
      const dx = (SIZE-dw)>>1, dy = (SIZE-dh)>>1;
      ctx.fillStyle = '#727272';
      ctx.fillRect(0,0,SIZE,SIZE);
      ctx.drawImage(image,left,top,w,h,dx,dy,dw,dh);
      const rgba = ctx.getImageData(0,0,SIZE,SIZE).data;
      for (let i=0, j=0; i<AREA; ++i, j+=4) {
        pixels[i] = rgba[j]/255;
        pixels[i+AREA] = rgba[j+1]/255;
        pixels[i+2*AREA] = rgba[j+2]/255;
      }
      const data = worker ? (await invoke(worker,{key:'head',pixels,dims:[1,3,SIZE,SIZE]})).data
        : await run(active.session, pixels);
      const boxes = [];
      for (let i=0; i<N; ++i) {
        const score = Math.min(1,data[4*N+i]);
        if (!(score >= cutoff)) continue;
        const x = (data[i]-dx)*w/dw, y = (data[N+i]-dy)*h/dh;
        const bw = data[2*N+i]*w/dw, bh = data[3*N+i]*h/dh;
        if (!(x>=0 && x<w && y>=0 && y<h && bw>0 && bh>0)) continue;
        // 丢弃切片内侧边缘截断的头，保留原图边缘的人。
        if ((left && x<bw*.45) || (top && y<bh*.45) ||
            (left+w<width && x>w-bw*.45) || (top+h<height && y>h-bh*.45)) continue;
        boxes.push({x:x+left,y:y+top,w:bw,h:bh,score});
      }
      return suppress(boxes);
    }

    // 精细模式不改变人数，只分 2×2 块补全人头标记，控制在单张 1 秒内。
    const detail = mode === 'detail', n = 2, ratio = .60;
    const tw = Math.max(1,Math.round(width*ratio)), th = Math.max(1,Math.round(height*ratio));
    const offsets = span => new Set(Array.from({length:n},(_,i)=>Math.round(i*span/(n-1))));
    const jobs = [];
    // 人数由密度模型给出。快速模式只用整图检测吸附标记，精细模式再分块补小人头。
    if (detail) for (const y of offsets(height-th)) for (const x of offsets(width-tw))
      jobs.push([x,y,tw,th,TILE_CONF]);
    const parallel = async () => {
      if (!active.workers.length || !jobs.length) return [];
      const results = [];
      let next = 0;
      try {
        await Promise.all(active.workers.map(async worker => {
          while (next < jobs.length) {
            const index = next++;
            results[index] = await scan(...jobs[index],worker);
          }
        }));
        return results.flat();
      } catch {
        next = jobs.length;
        active.workers.forEach(worker => worker.terminate());
        active.workers = [];
        return [];
      }
    };
    // 快速模式下人头检测只占主线程，密度推理在线程池中同时进行；精细模式的分块也要用线程池，改为先后执行。
    const densityTask = detail ? null : estimate(image, document.createElement('canvas'));
    densityTask?.catch(() => {});
    const pendingTiles = parallel();
    let candidates;
    try {
      candidates = await scan(0,0,width,height,CONF).finally(() => pendingTiles);
    } catch (error) {
      // 后台密度任务仍占着线程，等它结束再报错，避免下一次识别与它共用同一线程。
      await densityTask?.catch(() => {});
      throw error;
    }
    const rawTiles = await pendingTiles;
    if (detail && !active.workers.length) {
      for (const job of jobs) {
        await new Promise(resolve => setTimeout(resolve,0));
        rawTiles.push(...await scan(...job));
      }
    }
    const tiled = detail;
    const full = tiled ? candidates.filter(box=>box.score>=.35) : candidates;
    const merged = full.slice();
    if (tiled) {
      // 用分块去重后的候选数选择阈值，减少低密度画面的背景误检。
      const unique = suppress(rawTiles,.35);
      const count = unique.filter(b=>b.score>=.25).length;
      const threshold = count<55 ? .38 : count<200 ? .18 : TILE_CONF;
      const tiles = unique.filter(b=>b.score>=threshold);
      // 优先保留完整画面中的近景大头。切片只补小头，且同一头仅记一次。
      const maxSize = Math.max(width,height)*.10;
      const small = b => Math.max(b.w,b.h) <= maxSize;
      const same = (a,b) => iou(a,b) >= .30 ||
        (Math.abs(a.x-b.x) < .34*Math.max(a.w,b.w) && Math.abs(a.y-b.y) < .34*Math.max(a.h,b.h));
      for (const b of full) b.uncertain = small(b) && !tiles.some(t => same(t,b));
      for (const b of tiles) {
        if (small(b) && !merged.some(other => same(b,other))) merged.push({...b,uncertain:true});
      }
    }
    const heads = merged.map(({x,y,score,uncertain}) => ({x,y,score,uncertain:score < .28 || !!uncertain}));
    // 人数以密度估计为准，换成整数个点；能对上的点吸附到检测到的人头位置。
    const headMs = Math.round(performance.now() - start);
    const dens = await (densityTask || estimate(image, document.createElement('canvas'), true));
    dens.stages.heads = headMs;
    const {points} = window.FlowDensity.toPoints(dens.grid, dens.gw, dens.gh, dens.cellW, dens.cellH, heads);
    return {width,height,points,heads,estimate:dens.sum,densityModel:dens.model,stages:dens.stages,
      ms:Math.round(performance.now()-start),model:active.name,tiles:tiled?n*n:0,fallback:!active.workers.length};
  }

  window.Vision = Object.freeze({
    ready,
    detect: (image, mode) => schedule(() => detect(image, mode)),
    loadLocal: file => schedule(() => install(file)),
    reset: () => schedule(() => !active || active.local ? install() : active.name)
  });
})();
