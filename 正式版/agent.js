// 只读复核。原图、框选位置和逐点记录只供浏览器中的视觉工具使用。
(() => {
  'use strict';
  const panel = document.getElementById('agent');
  if (!panel) return;
  panel.innerHTML = `
    <div class="ar-head">
      <div><h2>智能复核</h2><p>由语言模型选择复核步骤，浏览器重新检测图片并核算密度。</p></div>
      <div class="ar-actions">
        <button id="ar-retry" hidden>重新连接</button>
        <button id="ar-start" class="primary" disabled>开始智能复核</button>
        <button id="ar-cancel" hidden>取消复核</button>
      </div>
    </div>
    <div class="ar-metrics">
      <span id="ar-model">正在检查模型连接…</span>
      <span>模型请求 <b id="ar-turns">0</b> / 4</span>
      <span>工具调用 <b id="ar-count">0</b> 次</span>
      <span class="ar-state" id="ar-state" role="status"></span>
    </div>
    <ol class="ar-log" id="ar-log" aria-live="polite"></ol>
    <p class="ar-note" id="ar-privacy"></p>
    <p class="ar-note">语言模型只选择复核步骤，建议可能有误。请以工具实测记录为准，人工核对遮挡、远景及裁切偏差。复核不能判定现场安全，不会修改人数、确认状态或触发处置。</p>`;
  const el = key => panel.querySelector('#ar-'+key);
  const labels = {recount:'切换模式复算',inspect:'局部放大复扫',density:'密度与预警核算',finish:'模型复核建议'};
  const snapshot = () => window.FlowReview?.snapshot() || null;
  let backend = null, running = null, record = null, connecting = false;
  const numeric = v => Number.isFinite(v) && v>0;
  const fmt = v => Number(v.toPrecision(5)).toString();
  const inside = window.FlowRegion.contains;
  const selected = (pts,r) => pts.filter(p=>inside(p,r));
  const difference = n => n>0 ? '+'+n : String(n);

  function summaryOf(s) {
    const corrected = selected(s.points,s.roi);
    const t = s.thresholds;
    return {
      raw:selected(s.raw,s.roi).length,corrected:corrected.length,
      doubts:corrected.filter(p=>p.uncertain).length,region:!!s.roi,
      area:numeric(s.area)?s.area:null,
      thresholds:Array.isArray(t)&&t.length===3&&t.every(numeric)&&t[0]<t[1]&&t[1]<t[2]?[...t]:null,
      quality:s.quality==='detail'?'detail':'fast',frames:s.frameCount
    };
  }
  function state(text,warn=false) {
    el('state').textContent = text;
    el('state').classList.toggle('ar-warn',warn);
    if (record) record.status = text;
  }
  function controls() {
    const available = backend?.available === true;
    el('start').hidden = !!running;
    el('start').disabled = !available || !snapshot() || connecting;
    el('cancel').hidden = !running;
    el('retry').hidden = connecting || available || !!running;
    if (!running && !record && !connecting)
      state(!available ? backend?.message || '未连接语言模型' : snapshot()?'等待启动':'请先完成图片检测',!available);
  }
  async function request(path,signal,payload) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort',abort,{once:true});
    const timer = setTimeout(abort,payload ? 180000 : 15000);
    try {
      const init = {mode:'same-origin',redirect:'error',cache:'no-store',signal:controller.signal};
      if (payload) Object.assign(init,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const response = await fetch('/api/agent/'+path,init);
      const data = await response.json();
      if (!response.ok) throw Error(typeof data?.error==='string' ? data.error : '语言模型服务异常');
      return data;
    } catch (error) {
      if (controller.signal.aborted) throw Error('模型响应超时');
      if (error instanceof SyntaxError || error instanceof TypeError) throw Error('无法连接智能复核服务');
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
    }
  }
  async function connect() {
    if (connecting || running) return;
    connecting = true;
    controls();
    el('model').textContent='正在检查模型连接…';
    try {
      backend = await request('status');
      if (typeof backend?.model!=='string' || !backend.model || typeof backend.local!=='boolean')
        throw Error('无法确认模型配置');
      el('model').textContent=(backend.local?'本机模型 · ':'公网模型 · ')+backend.model;
      el('privacy').textContent=(backend.local?'本机语言模型':'公网语言模型')+'仅接收统计数值、分析范围类型与模式。每轮最多请求 4 次，不发送图像、文件名、坐标或点位。';
    } catch(error) {
      backend = {available:false,message:error.message};
      el('model').textContent='模型未连接';
    } finally {
      connecting=false;
      controls();
    }
  }

  function check(job) {
    if (running!==job || job.abort.signal.aborted || snapshot()?.revision!==job.revision)
      throw Error('画面或参数已变化');
  }
  function row(job,action,reason) {
    const item=document.createElement('li');
    item.innerHTML='<span></span><div><strong></strong><p></p><p class="ar-evidence"></p></div>';
    item.querySelector('span').textContent=job.turns;
    item.querySelector('strong').textContent=labels[action];
    item.querySelector('p').textContent=reason;
    if (action==='finish') item.className='ar-final';
    el('log').append(item);
    return item;
  }
  function focusButton(item,rect,job) {
    const btn=document.createElement('button');
    btn.textContent='聚焦复扫区域';
    btn.onclick=()=>{
      if (record===job && snapshot()?.revision===job.revision) window.FlowReview.focus(rect);
    };
    item.append(btn);
  }
  function target(s) {
    if (s.roi) return {...s.roi};
    // 以疑点数量为主，低置信度和局部拥挤程度为辅，同分时优先中心区域。
    const w=s.width/3, h=s.height/3;
    const scores=Array(9).fill(0);
    scores[4]=.001;
    for(const p of s.raw) {
      const i=Math.min(2,Math.floor(p.x/w))+3*Math.min(2,Math.floor(p.y/h));
      scores[i]+=(p.uncertain?3:0)+1.1-(p.score??1);
    }
    const i=scores.indexOf(Math.max(...scores));
    return {x:i%3*w,y:Math.floor(i/3)*h,w,h};
  }
  async function crop(s,r) {
    // 裁片保留少量上下文，统计时严格回到原选区。
    const x=Math.max(0,Math.floor(r.x-r.w*.12)), y=Math.max(0,Math.floor(r.y-r.h*.12));
    const w=Math.min(s.width,Math.ceil(r.x+r.w*1.12))-x;
    const h=Math.min(s.height,Math.ceil(r.y+r.h*1.12))-y;
    // 裁片缩放不超过整图推理的比例（长边 2048），复扫前后的人数口径一致。
    const canvas=document.createElement('canvas'), scale=Math.min(1,1920/Math.max(w,h),2048/Math.max(s.width,s.height));
    canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
    canvas.getContext('2d').drawImage(s.image,x,y,w,h,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!blob) throw Error('局部裁切失败');
    const image=new Image(), url=URL.createObjectURL(blob);
    try {image.src=url;await image.decode();}
    finally {URL.revokeObjectURL(url);}
    return {image,x,y,w,h};
  }
  async function execute(job,s,tool) {
    const a=job.summary;
    if (tool==='density') {
      const value=a.area ? a.corrected/a.area : null;
      const density=Number.isFinite(value)?value:null;
      const t=a.thresholds;
      const valid=density!==null && !!t;
      const level=valid?t.filter(v=>density>=v).length:null;
      const margin=valid?Math.min(...t.map(v=>Math.abs(density-v))):null;
      const text=density===null?'请核对实际面积，无法复算密度。':
        a.corrected+' 人 ÷ '+(a.area < .005 ? fmt(a.area) : a.area.toFixed(2))+' m² ≈ '+fmt(density)+' 人/m²。'+
        (valid?['蓝','黄','橙','红'][level]+'色等级，距最近阈值 '+fmt(margin)+' 人/m²。':'阈值无效，无法判断等级。');
      return {data:{tool,density,level,margin},text};
    }
    let rect=null,before=a.raw,after,caption;
    if (tool==='recount') {
      const quality=a.quality==='fast'?'detail':'fast';
      const result=await Vision.detect(s.image,quality);
      after=selected(result.points,s.roi).length;
      caption=(a.region?'选区':'全图')+' · '+(quality==='fast'?'快速':'精细')+'模式';
    } else {
      rect=target(s);
      const patch=await crop(s,rect);
      check(job);
      const result=await Vision.detect(patch.image,'fast');
      before=selected(s.raw,rect).length;
      after=result.points.filter(p=>inside({x:patch.x+p.x*patch.w/result.width,y:patch.y+p.y*patch.h/result.height},rect)).length;
      caption=s.roi?'手选区域':'自动选取的局部';
    }
    const scope=tool==='recount'&&a.region?'整图重新检测，仅统计选区内及边界上的人头中心。':'';
    const text=caption+' · 原始 '+before+' 人，复扫 '+after+' 人，差值 '+difference(after-before)+' 人。'+scope;
    return {data:{tool,before,after},text,rect};
  }

  async function start() {
    const s=snapshot();
    if(!s || running || !backend?.available) return;
    if(!backend.local && !confirm('将调用公网模型 '+backend.model+'，每轮最多请求 4 次。仅发送人数、疑点数、面积、阈值、模式、范围类型、帧数和复核结果汇总。不发送图像、文件名、坐标或点位。确认开始智能复核？')) return;
    const job={revision:s.revision,abort:new AbortController(),summary:summaryOf(s),history:[],lines:[],turns:0,model:backend.model};
    record=running=job;
    el('log').replaceChildren();
    el('count').textContent='0';
    controls();
    let timer;
    try {
      for(let i=1;i<=4;i++) {
        check(job);
        job.turns=i;
        el('turns').textContent=i;
        const started=Date.now();
        const wait=()=>state('等待模型选择步骤 · 第 '+i+' 轮 · '+Math.floor((Date.now()-started)/1000)+' 秒');
        wait();timer=setInterval(wait,1000);job.timer=timer;
        const step=await request('step',job.abort.signal,{summary:job.summary,history:job.history});
        clearInterval(timer);
        check(job);
        const {action,reason,model}=step;
        if(model!==job.model || !Object.hasOwn(labels,action) || typeof reason!=='string' || !reason.trim() ||
           (action==='finish' && !job.history.length) || job.history.some(r=>r.tool===action))
          throw Error('模型返回了无效步骤或模型配置已变化');
        // 模型只负责选工具。避免把未经核对的数字、安全结论或处置指令当成实测结果。
        const unsafe=/安全范围|已安全|确认安全|处于安全|没有风险|无风险|无需人工|无需复核|无需疏散|立即.{0,5}(疏散|封锁|限流|放行|报警)|应当.{0,5}(疏散|封锁|限流|放行|报警)/.test(reason);
        // 只检查明确的切换目标，允许理由提及原模式，如“从快速切换至精细”。
        const target=action==='recount' && reason.match(/(?:切换|改用|换用|改为|换成|转为|切至|切到|切回)\s*(?:至|到|为|成|回)?\s*(快速|精细)(?!地)/);
        const wrongMode=target && target[1]===(job.summary.quality==='fast'?'快速':'精细');
        const unsupported=/\d|模型理由含.+已隐藏/.test(reason) || unsafe || wrongMode;
        const note=unsupported?'模型理由含未经核实的判断，已隐藏。请人工核对工具记录。':reason;
        const item=row(job,action,note);
        job.lines.push(labels[action]+' · '+note);
        if(action==='finish') {
          if(unsupported) {
            item.classList.remove('ar-final');
            state('模型已停止，建议未通过核验 · 请人工复核',true);
            return;
          }
          state('复核已完成，等待人工核对');
          return;
        }
        el('count').textContent=job.history.length+1;
        state('正在执行'+labels[action]);
        const result=await execute(job,s,action);
        check(job);
        job.history.push(result.data);
        job.lines.push(result.text);
        item.querySelector('.ar-evidence').textContent=result.text;
        if(result.rect) focusButton(item,result.rect,job);
      }
      throw Error('已达到本轮请求上限');
    } catch(err) {
      if(running===job) state((job.history.length?'复核部分完成，已停止 · ':'复核失败 · ')+err.message,true);
    } finally {
      clearInterval(timer);
      if(running===job) {running=null;controls();}
    }
  }
  function stop(clear) {
    if(running) {
      clearInterval(running.timer);
      running.abort.abort();
      running=null;
      state('已取消，未完成步骤不计入复核结果',true);
    }
    if(clear) {
      record=null;
      el('log').replaceChildren();
      el('turns').textContent=el('count').textContent='0';
    }
    controls();
  }
  el('start').onclick=start;
  el('retry').onclick=connect;
  el('cancel').onclick=()=>stop(false);
  window.addEventListener('flowchange',()=>stop(true));
  window.AgentReview=Object.freeze({report:()=>{
    if(!record || record.revision!==snapshot()?.revision) return '';
    return ['智能复核 · '+record.model,record.status,'模型请求 '+record.turns+' 次，完成工具调用 '+record.history.length+' 次',...record.lines,'仅供人工核查，未自动修改结果。'].join('\n');
  }});
  connect();
})();
