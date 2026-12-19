'use strict';
(()=>{
const $=id=>document.getElementById(id), text=(id,s)=>$(id).textContent=s;
const icons={
 book:'M3 4Q8 2 12 5Q16 2 21 4V20Q16 18 12 21Q8 18 3 20Z M12 5V21',
 shield:'M12 2L21 6V12Q21 18 12 22Q3 18 3 12V6Z M8 12L11 15L16 9',
 layers:'M2 7L12 2L22 7L12 12Z M2 12L12 17L22 12 M2 17L12 22L22 17',
 image:'M3 20V4H21V20Z M3 17L9 11L13 15L16 12L21 17 M15 8H16',
 plus:'M5 12H19 M12 5V19',minus:'M5 12H19',undo:'M9 5L3 11L9 17 M3 11H15Q21 11 21 19',
 hand:'M6 12V6Q8 3 10 6V11V3Q12 1 14 3V11V5Q16 3 18 5V12V8Q22 6 22 10V16Q21 22 16 22H11Q7 22 2 13Q1 9 6 12Z',
 polygon:'M4 8L13 4M16 5L20 13M19 16L9 20M6 18L3 11 M1 7H5V11H1Z M12 2H16V6H12Z M18 12H22V16H18Z M5 17H9V21H5Z',
 ruler:'M2 16L16 2L22 8L8 22Z M6 12L9 15 M10 8L12 10 M14 4L17 7',
 crop:'M4 9V4H9 M15 4H20V9 M20 15V20H15 M9 20H4V15',
 check:'M4 12L10 18L20 6',save:'M12 3V15 M7 10L12 15L17 10 M4 16V21H20V16'
};
document.querySelectorAll('[data-icon]').forEach(el=>el.insertAdjacentHTML('afterbegin','<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+icons[el.dataset.icon]+'"/></svg>'));
const canvas=$('overlay'),g=canvas.getContext('2d'),stage=$('stage'),params=[...document.querySelectorAll('.results #area,.limits input')];
let frames=[],index=0,roi=null,fullArea='',mode='move',scale=1,dx=0,dy=0,drag=null,view={},review=false,out={},summary={},job=0,loading=false,quality='fast',ready=null,revision=0,switching=false;
const cur=()=>frames[index],clamp=(n,a,b)=>Math.max(a,Math.min(n,b)),n2=v=>Number.isFinite(v)?v.toFixed(2):'—';
const {contains,polygon}=window.FlowRegion;
const inside=p=>contains(p,roi);
const ground=window.FlowCalibration,riskHeat=window.FlowRiskHeat;
const thresholdError='阈值须满足 0 < 黄色 < 橙色 < 红色。';
let heatCache=null;
let calibration=null;
const calibrating=()=>mode==='calibrate';
let draft=null,playing=false,playTimer;
const editing=()=>!!draft||!!drag?.editing;
const transient=()=>editing()||playing;
const activeRegion=()=>calibrating()?roi:draft?draft.preview:drag?.editing?drag.preview:roi;
const corners=r=>r.vertices||[{x:r.x,y:r.y},{x:r.x+r.w,y:r.y},{x:r.x+r.w,y:r.y+r.h},{x:r.x,y:r.y+r.h}];
const press=(id,v)=>$(id).setAttribute('aria-pressed',v);
function error(msg=''){$('problem').hidden=!msg;text('problem',msg)}
function makeCanvas(w,h){const c=document.createElement('canvas');c.width=w;c.height=h;return c}
function relativeHeat(f,points){
 const m=800/Math.max(f.width,f.height),c=makeCanvas(Math.max(1,Math.round(f.width*m)),Math.max(1,Math.round(f.height*m)));
 const h=window.simpleheat(c).radius(18,27).gradient({.05:'#295aca',.42:'#168aff',.75:'#00cdeb',1:'#6dffdd'});
 h.data(points.map(p=>[Math.round(p.x*m),Math.round(p.y*m),1])).max(3).draw(.03);
 return c;
}
// 补删点、撤销和重新识别均会替换 points 数组。只保留当前帧，改阈值时复用局部密度。
function heatLayer(f,points,region,area,limits) {
 if(heatCache?.points!==f.points||heatCache.region!==region||heatCache.area!==area||heatCache.calibration!==calibration){
  const {width,height}=f;
  heatCache={points:f.points,region,area,calibration,
   field:area?riskHeat.build({width,height,points,region,area,calibration}):null,
   layer:area?null:relativeHeat(f,points)};
 }
 if(area&&heatCache.field&&heatCache.key!==limits.join(',')){
  heatCache.layer=riskHeat.paint(heatCache.field,limits);
  heatCache.key=limits.join(',');
 }
 return heatCache.layer;
}
function updateHeat(f,points,region,area,limits){
 const legend=$('legend'),on=$('heat').checked;
 legend.hidden=!on;
 const failed=area&&(!limits||!Number.isFinite(summary.v));
 const show=on&&!editing()&&!failed;
 const layer=show?heatLayer(f,points,region,area,limits):null;
 summary.layer=layer;
 const unavailable=show&&area&&!layer;
 const hint=!limits?'请填写三个递增的正数。':editing()?'完成操作后更新预警。':!area?'确定面积后，阈值才会影响热力图。':
  failed?'请检查面积数值。':unavailable?'请核对选区和面积。':
  !on?'热力图已关闭，仅更新平均预警。':'调整阈值，局部热力图和平均预警同步更新。';
 text('heatHint',hint);
 $('heatHint').classList.toggle('warn',!limits||!!failed||!!unavailable);
 if(!on){legend.replaceChildren();return}
 if(editing()){text('legend','完成操作后更新热力图');return}
 if(failed||unavailable){
  text('legend',(!limits?'阈值无效':failed?'面积无效':'无法估算局部密度')+' · 暂停着色');
  return;
 }
 if(!area){
  legend.innerHTML='<span><b>相对聚集度</b> · 标定地面或填写面积后按阈值着色</span><span>低<i></i>高</span>';
  return;
 }
 const [yellow,orange,red]=limits;
 legend.innerHTML='<b>局部密度（人/m²）</b><span class="scale"><span>蓝 &lt; '+yellow+'</span><span>黄 ≥ '+yellow+'</span><span>橙 ≥ '+orange+'</span><span>红 ≥ '+red+'</span></span>';
}
function trace(vertices,s,closed=true){
 vertices.forEach((p,i)=>i?g.lineTo(p.x*s,p.y*s):g.moveTo(p.x*s,p.y*s));
 if(closed)g.closePath();
}
function draw(){
 const f=cur();if(!f)return;
 const W=stage.clientWidth,H=stage.clientHeight,d=Math.min(devicePixelRatio,2);
 canvas.width=W*d;canvas.height=H*d;g.scale(d,d);
 const s=Math.min(W/f.width,H/f.height)*scale,w=f.width*s,h=f.height*s;
 dx=clamp(dx,-Math.max(0,(w-W)/2),Math.max(0,(w-W)/2));dy=clamp(dy,-Math.max(0,(h-H)/2),Math.max(0,(h-H)/2));
 const x=(W-w)/2+dx,y=(H-h)/2+dy;
 view={x,y,s};g.translate(x,y);g.beginPath();g.rect(0,0,w,h);g.clip();
 if($('hidePhoto').checked){
  const gradient=g.createRadialGradient(w/2,h/2,0,w/2,h/2,Math.max(w,h)*.67);
  gradient.addColorStop(0,'#113a63');gradient.addColorStop(1,'#071c38');
  g.fillStyle=gradient;g.fillRect(0,0,w,h);
  g.strokeStyle='#438ac333';g.lineWidth=1;g.beginPath();
  for(let i=0;i<w;i+=32){g.moveTo(i,0);g.lineTo(i,h)}
  for(let j=0;j<h;j+=32){g.moveTo(0,j);g.lineTo(w,j)}
  g.stroke();g.strokeStyle='#4689c388';g.strokeRect(0,0,w,h);
 }else if(f.image)g.drawImage(f.image,0,0,w,h);
 const region=activeRegion(),active=region?f.points.filter(p=>contains(p,region)):f.points;
 text('totalCount',f.points.length);
 text('regionLabel',editing()&&!calibrating()?'预览':'区内');
 text('regionCount',region?active.length:'—');
 if(summary.layer){
  g.save();
  if(region){g.beginPath();trace(corners(region),s);g.clip()}
  g.globalAlpha=summary.a ? .7 : .77;g.drawImage(summary.layer,0,0,w,h);g.restore();
 }
 if(region&&!calibrating()){
  g.fillStyle='#021226a6';g.beginPath();g.rect(0,0,w,h);trace(corners(region),s);g.fill('evenodd');
 }
 if($('line').checked&&frames.length>1){
  const ly=h*$('height').value/100;g.fillStyle='#132d37';g.fillRect(0,ly-2,w,4);g.setLineDash([9,6]);g.strokeStyle='#fbfcfa';g.lineWidth=2;g.beginPath();g.moveTo(0,ly);g.lineTo(w,ly);g.stroke();g.setLineDash([]);
 }
 for(const p of f.points){
  const u=p.x*s,v=p.y*s;
  const included=contains(p,region);
  if($('dots').checked){
   g.globalAlpha=included?1:.27;
   if(p.estimated){
    // 密度格内估计点：没有对应的人头检测，画成小空心点。
    g.strokeStyle=included?'#0a6da1':'#617578';g.fillStyle='#ffffffcc';g.lineWidth=1.5;
    g.beginPath();g.arc(u,v,2.6,0,Math.PI*2);g.fill();g.stroke();g.globalAlpha=1;
   }else{
   g.fillStyle=p.manual?'#6d30d7':included?'#0a6da1':'#617578';g.strokeStyle='white';g.lineWidth=1.5;
   g.beginPath();g.arc(u,v,4,0,Math.PI*2);g.fill();g.stroke();g.globalAlpha=1;
   }
  }
  if(included&&p.uncertain&&$('suspects').ariaPressed==='true'){
   g.save();g.translate(u,v);g.rotate(Math.PI/4);g.strokeStyle='#482300';g.lineWidth=4;g.strokeRect(-6,-6,12,12);g.strokeStyle='#ffc045';g.lineWidth=2;g.strokeRect(-6,-6,12,12);g.restore();
  }
 }
 if(calibrating()){
  const pts=draft.points;
  g.save();g.lineJoin='round';
  g.beginPath();trace(draft.line,s,draft.line.length===4);
  g.lineWidth=5;g.strokeStyle='#092238';g.stroke();
  g.setLineDash([8,4]);g.lineWidth=2.5;g.strokeStyle=draft.problem?'#ff856b':'#ffe177';g.stroke();
  g.setLineDash([]);
  if(pts.length===4){g.fillStyle='#ffe17722';g.fill()}
  g.font='bold 15px Arial';g.textAlign='center';g.textBaseline='middle';
  pts.forEach(({x,y},i)=>{
   g.beginPath();g.arc(x*s,y*s,4,0,Math.PI*2);g.fillStyle='#ffdf72';g.fill();
   const u=clamp(x*s+(x*s<w/2?16:-16),14,w-14),v=clamp(y*s+(y*s<h/2?16:-16),14,h-14);
   g.beginPath();g.arc(u,v,12,0,Math.PI*2);g.fill();g.lineWidth=2;g.strokeStyle='#071e3b';g.stroke();
   g.fillStyle='#071e3b';g.fillText(i+1,u,v+1);
  });
  g.restore();
 }
 const vertices=calibrating()?[]:draft?draft.line:drag?.editing?drag.line:region?corners(region):[];
 if(vertices.length){
  const invalid=editing()&&!region&&vertices.length>=3;
  g.lineJoin='round';g.beginPath();trace(vertices,s,vertices.length>=3);
  g.lineWidth=5;g.strokeStyle='#012437';g.stroke();
  if(editing())g.setLineDash([7,4]);
  g.lineWidth=2.5;g.strokeStyle=invalid?'#ffb74d':'#59ffcf';g.stroke();g.setLineDash([]);
  if(draft||region?.vertices||drag?.vertex!=null){
   (draft?.points||vertices).forEach(({x,y},i)=>{
    const first=draft&&i===0;
    g.beginPath();g.arc(x*s,y*s,first?7:5,0,Math.PI*2);
    g.strokeStyle='#042937';g.lineWidth=2;g.fillStyle=first?'#ffdb70':'#8fffe2';g.fill();g.stroke();
   });
  }
 }
 text('zoom',Math.round(scale*100)+'%');
}
new ResizeObserver(draw).observe(stage);new ResizeObserver(()=>{if(frames.length>1&&out.counts)drawChart()}).observe($('chart'));
function drawChart(){
 const values=out.counts?.length===frames.length?out.counts:frames.map(f=>f.points.filter(inside).length),low=Math.max(0,Math.min(...values)-2),high=Math.max(...values)+2;
 text('currentCount','第 '+(index+1)+' 张 · '+values[index]+' 人');
 const split=648;
 const line=values.map((v,i)=>[48+i*(split-48)/(frames.length-1),117-102*(v-low)/(high-low)]);
 const path=pts=>pts.map(p=>p.join(',')).join(' ');
 const compact=$('chart').clientWidth<480;
 $('chart').setAttribute('viewBox',compact?'0 -7 680 175':'0 0 680 155');
 let svg='<g fill="#9ab8d4" font-family="sans-serif" font-size="'+(compact?24:16)+'">';
 for(const v of [low,Math.round((high+low)/2),high]){
  const y=117-102*(v-low)/(high-low);
  svg+='<path stroke="#284762" d="M48 '+y+'H648"/><text x="40" y="'+(y+5)+'" text-anchor="end">'+v+'</text>';
 }
 svg+='<polygon fill="#143d62" points="48,117 '+path(line)+' '+split+',117"/><polyline stroke="#54c6ff" stroke-width="3" fill="none" points="'+path(line)+'"/>';
 svg+='<circle fill="#54c6ff" cx="'+line[index][0]+'" cy="'+line[index][1]+'" r="5"/><text x="48" y="145">首张</text><text x="'+split+'" y="145" text-anchor="middle">末张</text>';
 $('chart').innerHTML=svg+'</g>';
}
function series(){
 const multi=frames.length>1;
 $('timeline').hidden=$('inputs').hidden=$('multi').hidden=$('lineLabel').hidden=!multi;$('single').hidden=multi;
 text('sequence',multi?frames.length+' 张':frames.length?'单图':'等待导入');
 if(!multi){
  out={};
  for(const id of ['entered','exited','flowNote','currentCount','position','chart'])text(id,'');
  $('frame').max=1;$('frame').value=1;
  return;
 }
 $('frame').max=frames.length;$('frame').value=index+1;text('position',(index+1)+' / '+frames.length);
 text('chartTitle',(roi?'区内':'全图')+'人数（人）');
 text('sequence',(roi?'选区':'全图')+' · '+frames.length+' 张');
 $('prev').disabled=!index;$('next').disabled=index===frames.length-1;
 text('lineValue',$('height').value+'%');
 out=window.Series.analyze(frames,{interval:$('interval').valueAsNumber,line:$('height').value/100,roi});
 for(const k of ['entered','exited','flowNote'])text(k,out[k]??'—');
 drawChart();
}
function changed(){
 revision++;
 window.dispatchEvent(new Event('flowchange'));
}
function layout(hasImage){
 document.body.classList.toggle('empty',!hasImage);
 const parent=hasImage?$('upload'):$('drop');
 if(hasImage)parent.append($('actions'));
 else parent.insertBefore($('actions'),parent.querySelector('small'));
 for(const el of document.querySelectorAll('.switches input,.toolbar button,.zoom button,#area'))el.disabled=!hasImage;
}
function clearGround(){
 calibration=null;
 $('widthM').value=$('heightM').value='';
 $('manualArea').open=false;
 $('calibrationForm').hidden=$('clearCalibration').hidden=true;
 $('manualArea').hidden=false;$('calibrate').disabled=true;
 text('areaSource','未标定');text('measuredArea','—');text('coverage','—');
 $('areaNote').classList.remove('warn');
 text('calibrateText','标定地面');
 text('areaNote','用地面已知长宽的矩形标定一次，划区后自动估算面积。');
}
function clear(){
 clearGround();
 heatCache=null;
 $('legend').hidden=true;$('legend').replaceChildren();
 pause();draft=drag=roi=null;
 frames=[];index=0;restore();layout(false);stage.style.aspectRatio='';
 fullArea=$('area').value='';summary={};scale=1;dx=dy=0;
 canvas.width=1;canvas.height=1;
 for(const id of ['raw','count','density','doubt'])text(id,'—');
 text('title','图像分析');$('title').title='';
 text('scope','全图研判');text('areaLabel','全图面积（m²）');
 text('state','等待导入');$('state').classList.remove('checked');
 $('emptyWarning').hidden=true;$('risk').removeAttribute('style');
 text('level','暂无预警');text('tip','导入图片后可标定地面，计算密度。');
 text('hint','请使用获授权的图片，禁止导入真实监控图。');text('timing','');
 $('confirm').disabled=$('export').disabled=true;series();update();changed();
}
window.FlowReview=Object.freeze({
 snapshot(){
  const f=cur();
  if(!f||loading||switching||transient())return null;
  const {a,limits}=summary;
  return {image:f.image,points:f.points.map(p=>({...p})),raw:f.raw.map(p=>({...p})),width:f.width,height:f.height,roi:roi?structuredClone(roi):null,
   area:a>0?a:null,thresholds:limits?.slice()??null,frameCount:frames.length,quality:f.quality,model:f.model,revision};
 },
 focus(rect){
  const f=cur();if(!f||loading||switching||transient()||!rect)return;
  const {x,y,w,h}=rect;
  if(![x,y,w,h].every(Number.isFinite)||w<=0||h<=0)return;
  const W=stage.clientWidth,H=stage.clientHeight,fit=Math.min(W/f.width,H/f.height);
  scale=clamp(.74*Math.min(W/w,H/h)/fit,1,10);
  dx=(f.width/2-x-w/2)*fit*scale;dy=(f.height/2-y-h/2)*fit*scale;
  draw();stage.scrollIntoView({behavior:'smooth',block:'center'});
 }
});
function measureArea(f,region){
 const pending=editing(),manual=$('area').valueAsNumber;
 const result=!calibrating()&&calibration&&region?ground.measure(calibration,region):null;
 const a=result?.ok?result.area:!pending&&!calibration&&manual>0?manual:null;
 const source=calibrating()?'标定中':result?.ok?'标定估算':result?'无法估算':calibration?'已标定':a?'手动填写':'未标定';
 const fraction=ground.coverage(region,f.width,f.height);
 text('coverage',fraction==null?'—':fraction>0&&fraction<.0001?'<0.01%':n2(fraction*100)+'%');
 const areaLabel=!a?'—':a<.005?'<0.01':n2(a);
 text('measuredArea',areaLabel);
 $('compactArea').hidden=pending||!region||!a;
 text('compactArea',areaLabel+' m²');
 text('areaSource',source);
 text('calibrateText',calibration?'重新标定':'标定地面');
 $('manualArea').hidden=!!calibration||calibrating();
 $('clearCalibration').hidden=!calibration||calibrating();
 $('areaNote').classList.toggle('warn',!!result&&(!result.ok||result.extrapolated));
 const note=calibrating()?'沿同一平面上的矩形依次点四角，在图片下方填两条相邻边的长度。':
  result?.ok?('参考 '+calibration.widthM+' × '+calibration.heightM+' 米。'+(result.extrapolated?'选区超出参考范围，外推误差可能较大。':'仅适用于同一地面，斜拍和畸变会带来误差。')):
  result?result.error:calibration?'已保留标定，请划出同一平面上的地面区域。全图不自动换算。':
  a?'手填面积按画面均摊，未校正透视。划区后需重填。':'用地面已知长宽的矩形标定一次，划区后自动估算面积。';
 text('areaNote',note);
 return {a,source,note};
}
function update(){
 const values=params.slice(1).map(el=>el.valueAsNumber);
 const limits=riskHeat.level(0,values)<0?null:values;
 if(!cur()){
  text('heatHint',limits?'确定面积后，热力图和预警共用这组阈值。':thresholdError);
  $('heatHint').classList.toggle('warn',!limits);
  return;
 }
 const f=cur(),region=activeRegion(),matches=p=>contains(p,region);
 const pts=f.points.filter(matches),n=pts.length,raw=f.raw.filter(matches).length;
 const {a,source,note}=measureArea(f,region);
 const v=a>0?n/a:NaN;
 const k=!editing()&&limits?riskHeat.level(v,limits):-1,valid=k>=0;
 const level=valid?['蓝色 · 低风险','黄色 · 关注','橙色 · 较高风险','红色 · 高风险'][k]:!limits?'阈值无效':a?'面积无效':'待补充参数';
 const colors=[['#123a63','#80d3ff','#369bf6'],['#3c341d','#ffda6f','#ffda44'],['#472c1d','#ffaf6a','#ff8a32'],['#492330','#ff9d9d','#f04444']][k];
 $('risk').style.cssText=colors?'--bg:'+colors[0]+';--fg:'+colors[1]+';--tone:'+colors[2]:'';
 text('level',calibrating()?'标定中':editing()?'划区中':level);text('tip',editing()?'完成操作后，按当前地面面积核算。':valid?['低于黄色阈值，仍需核对漏检。','达到黄色阈值，建议关注人群聚集处。','达到橙色阈值，请优先核查拥挤区域。','达到红色阈值，请立即人工核查。'][k]:!limits?thresholdError:a?'请检查面积数值。':'确认地面面积后计算密度和预警级别。');
 $('emptyWarning').hidden=raw>0||editing();
 text('scope',editing()&&!calibrating()?(region?'选区预览':'全图参考'):roi?'选区研判':'全图研判');text('areaLabel',(roi?'选区':'全图')+'面积（m²）');
 text('raw',raw);text('count',n);text('density',!editing()&&a>0?n2(v):'—');text('doubt',pts.filter(p=>p.uncertain).length);
 text('state',calibrating()?'标定中':editing()?'划区中':review?'已复核':'待复核');$('state').classList.toggle('checked',review&&!editing());
 $('confirm').disabled=transient()||!valid||review||loading||switching||frames.length>1&&!($('interval').valueAsNumber>0);
 const locked=loading||switching;
 $('area').disabled=editing()||locked||!!calibration;
 $('calibrate').disabled=$('measureTool').disabled=$('clearCalibration').disabled=editing()||locked;
 $('calibrationForm').hidden=!calibrating();
 $('finishRegion').hidden=calibrating();$('progressCorners').hidden=!calibrating();
 for(const id of ['move','add','remove','select','polygon','play','frame','prev','next','finishRegion','undoVertex','cancelRegion'])$(id).disabled=locked;
 $('reset').disabled=locked||!roi&&!draft;
 $('undo').disabled=locked||!f.history.length||editing();$('export').disabled=locked||transient();
 $('prev').disabled=locked||!index;$('next').disabled=locked||index===frames.length-1;
 $('regionTools').hidden=!!draft;$('drawingTools').hidden=!draft;
 $('finishRegion').disabled=locked||!draft?.valid;
 $('undoVertex').disabled=locked||!draft?.points.length;
 $('regionHint').hidden=false;
 if(calibrating()){
  $('regionHint').classList.toggle('invalid',!!draft.problem);
  text('regionHint',draft.problem||(draft.points.length===4?'四角已选，填写图片下方的实际边长。':'按顺序点选地面矩形四角 · '+draft.points.length+' / 4'));
  checkCalibration();
 }else if(draft){
  $('regionHint').classList.toggle('invalid',!!draft.problem);
  text('regionHint',draft.problem||('已落 '+draft.points.length+' 点 · '+(draft.points.length<3?'点选至少 3 处，点起点闭合。':'点起点、双击或 Enter 完成。')));
 }else if(mode==='select'){
  $('regionHint').classList.remove('invalid');text('regionHint','拖动绘制矩形，松开完成，Esc 取消。');
 }else{
  $('regionHint').classList.remove('invalid');
  text('regionHint',roi?.vertices?'拖动顶点微调范围，松开后更新统计。':roi?'矩形选区已生效，重新划区可修改范围。':'沿边界点选至少 3 处，闭合后可拖动顶点。');
 }
 text('source','本机识别');const masked=$('hidePhoto').checked;
 const title=masked?'本机图片 · 底图已隐藏':f.name;
 text('title',title);$('title').title=title;
 $('timing').dataset.stages=JSON.stringify({...f.stages,estimate:f.estimate,model:f.densityModel});
 text('timing',(f.quality==='detail'?'精细':'快速')+(f.fallback?' · 当前设备未启用并行线程':'')+' · 推理 '+Math.round(f.ms)+' ms · 含解码 '+f.elapsed+' ms');

 text('hint',{calibrate:'按顺时针或逆时针方向点选，Esc 取消。',move:roi?.vertices?'按标记点计数，含边界。实心为检测到的人头，空心为密度估计点。':'滚轮缩放，放大后拖动平移。实心为检测到的人头，空心为密度估计点。',polygon:'按标记点计数，含边界。金色圆点为起点。',select:'拖动框选区域，按点位中心计数。',add:'点击漏检位置补点，紫点表示人工添加。',remove:'点击标记删除误检，可撤销。'}[mode]);
 summary={raw,n,a,limits,v,level,source,note};
 updateHeat(f,pts,region,a,limits);draw();
}
function tool(name){
 pause();
 mode=name;drag=null;draft=name==='polygon'||calibrating()?{points:[],line:[],valid:null,preview:null}:null;
 for(const id of ['move','polygon','select','add','remove'])press(id,id===name);
 if(['add','remove'].includes(name))$('dots').checked=true;
 canvas.style.cursor=name==='move'?'grab':'crosshair';update();
}
function restore(){
 if(roi)$('area').value=fullArea;
 roi=null;review=false;
}
function show(data,interval=3,recompute=false){
 if(recompute){
  frames=data;review=false;error();tool('move');series();changed();return;
 }
 clearGround();heatCache=null;frames=data;layout(true);index=data.length-1;restore();scale=1;dx=dy=0;
 fullArea=$('area').value='';$('height').value=50;$('interval').value=interval;$('line').checked=false;
 $('dots').checked=true;press('suspects',true);
 stage.style.aspectRatio=String(clamp(cur().width/cur().height,1.6,2.25));
 error();tool('move');series();changed();
}
for(const id of ['move','polygon','select','add','remove'])$(id).onclick=()=>{
 const notify=transient()||id==='polygon';
 tool(id);if(notify)changed();
};
$('reset').onclick=()=>{restore();tool('move');series();changed()};
$('confirm').onclick=()=>{review=true;update()};
$('suspects').onclick=()=>{press('suspects',$('suspects').ariaPressed!=='true');draw()};
$('hidePhoto').onchange=$('heat').onchange=update;
for(const id of ['dots','line'])$(id).onchange=draw;
params.forEach(el=>el.oninput=()=>{review=false;update();changed()});
for(const id of ['height','interval'])$(id).oninput=()=>{
 review=false;if(id==='height')$('line').checked=true;series();update();changed();
};
function zoom(to,x=stage.clientWidth/2,y=stage.clientHeight/2){
 const z=clamp(to,1,10),ratio=z/scale;
 dx=dx*ratio+(x-stage.clientWidth/2)*(1-ratio);dy=dy*ratio+(y-stage.clientHeight/2)*(1-ratio);scale=z;draw();
}
$('minus').onclick=()=>zoom(scale/1.4);$('plus').onclick=()=>zoom(scale*1.4);$('zoom').onclick=()=>zoom(1);
canvas.onwheel=ev=>{ev.preventDefault();zoom(scale*(ev.deltaY<0?1.16:1/1.16),ev.offsetX,ev.offsetY)};
function point(ev){
 const b=canvas.getBoundingClientRect(),x=(ev.clientX-b.left-view.x)/view.s,y=(ev.clientY-b.top-view.y)/view.s;
 return {unclamped:{x,y},x:clamp(x,0,cur().width),y:clamp(y,0,cur().height),outside:x<0||y<0||x>cur().width||y>cur().height};
}
function edited(){review=false;update();series();changed()}
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)*view.s;
function checkedPolygon(points){
 const shape=polygon(points);
 if(!shape||Math.min(shape.w,shape.h)*view.s<5)return null;
 const twiceArea=points.reduce((sum,a,i)=>{
  const b=points[(i+1)%points.length];return sum+a.x*b.y-b.x*a.y;
 },0);
 return Math.abs(twiceArea)*view.s**2>=36?shape:null;
}
function commitRegion(region){
 if(!roi)fullArea=$('area').value;
 roi=region;$('area').value='';review=false;
 tool('move');series();changed();
}
function checkCalibration(){
 const {points}=draft;
 const w=$('widthM').valueAsNumber,h=$('heightM').valueAsNumber;
 draft.solution=points.length===4?ground.create(points,w,h):null;
 $('applyCalibration').disabled=loading||switching||!draft.solution?.ok;
 const msg=draft.problem||(!draft.solution?'参考矩形与测量范围须在同一平面。建议选择清晰、较大的矩形。':
  !(w>0&&h>0)?'请填写两条相邻边的实际长度，均需大于零。':
  draft.solution.ok?(roi?'确认后自动估算已有选区的面积。':'确认后自动用标定框作为初始选区。'):draft.solution.error);
 text('calibrationHint',draft.problem&&draft.solution&&!draft.solution.ok&&w>0&&h>0?draft.solution.error:msg);
}
function startCalibration(){
 $('widthM').value=$('heightM').value='';
 tool('calibrate');changed();
 if(stage.getBoundingClientRect().top<0)stage.scrollIntoView({block:'center'});
}
$('measureTool').onclick=$('calibrate').onclick=startCalibration;
$('widthM').oninput=$('heightM').oninput=()=>{if(calibrating())checkCalibration()};
$('calibrationForm').onsubmit=e=>{
 e.preventDefault();
 if(!calibrating()||loading||switching)return;
 checkCalibration();
 if(!draft.solution?.ok)return;
 calibration=draft.solution;
 if(!roi)roi=polygon(calibration.points);
 fullArea=$('area').value='';$('manualArea').open=false;review=false;
 tool('move');series();changed();
};
$('clearCalibration').onclick=()=>{
 clearGround();review=false;update();changed();
};
function refreshDraft(){
 const points=draft.points;
 if(calibrating()){
  draft.line=points;
  const geometry=points.length===4?ground.create(points,1,1):null;
  draft.problem=geometry&&!geometry.ok?'四角无效，请撤上一点再试。':'';
  update();return;
 }
 draft.valid=checkedPolygon(points);
 draft.line=points;draft.preview=draft.valid;
 draft.problem=points.length>=3&&!draft.valid?'区域交叉或过小，请撤上一点再试。':'';
 update();
}
function finishRegion(){
 if(!draft||calibrating())return;
 if(draft.valid)commitRegion(draft.valid);
 else if(draft.points.length<3)text('regionHint','至少点选 3 处才能闭合。');
}
function cancelRegion(){
 const notify=transient();
 tool('move');if(notify)changed();
}
$('finishRegion').onclick=finishRegion;
$('undoVertex').onclick=()=>{draft.points.pop();refreshDraft()};
$('cancelRegion').onclick=cancelRegion;
function addVertex(p,touch){
 const points=draft.points;
 if(calibrating()){
  if(points.length===4)return;
  points.push({x:p.x,y:p.y});refreshDraft();return;
 }
 if(points.length>1&&distance(points[0],p)<(touch?15:10))return finishRegion();
 if(points.length&&distance(points.at(-1),p)<4){
  if(performance.now()-draft.lastTap<500)finishRegion();
  return;
 }
 draft.lastTap=performance.now();
 points.push({x:p.x,y:p.y});refreshDraft();
}
function vertexAt(p,touch){
 if(mode!=='move'||!roi?.vertices)return -1;
 let closest=-1,min=touch?17:10;
 roi.vertices.forEach((t,i)=>{const d=distance(t,p.unclamped);if(d<min){min=d;closest=i}});
 return closest;
}
canvas.onpointerdown=ev=>{
 if(!ev.isPrimary||ev.button!==0||loading||switching||!cur())return;
 const p=point(ev);if(p.outside&&mode!=='move')return;
 if(playing){pause();update();changed()}
 const vertex=vertexAt(p,ev.pointerType==='touch');
 canvas.setPointerCapture(ev.pointerId);
 drag={p,x:ev.clientX,y:ev.clientY,dx,dy,vertex:vertex<0?null:vertex};
};
function motion(ev){
 if(!ev.isPrimary||!cur()||loading||switching)return;
 const b=point(ev);
 if(!drag){
  if(mode==='move')canvas.style.cursor=vertexAt(b,false)>=0?'move':'grab';
  if(draft&&draft.points.length&&ev.pointerType==='mouse'){
   if(calibrating()){
    draft.line=b.outside||draft.points.length===4?draft.points:[...draft.points,b];
    draw();return;
   }
   const points=draft.points,near=b.outside||distance(points[0],b)<10||distance(points.at(-1),b)<4;
   draft.line=near?points:[...points,b];
   draft.preview=near?draft.valid:checkedPolygon(draft.line);
   update();
  }
  return;
 }
 if(drag.vertex!=null||mode==='select'){
  if(!drag.editing&&Math.hypot(ev.clientX-drag.x,ev.clientY-drag.y)<2)return;
  if(!drag.editing){drag.editing=true;changed()}
  const a=drag.p;
  if(drag.vertex!=null){
   drag.line=roi.vertices.slice();drag.line[drag.vertex]=b;
   drag.preview=checkedPolygon(drag.line);
  }else{
   const rect={x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)};
   drag.line=corners(rect);
   drag.preview=Math.min(rect.w,rect.h)*view.s>4?rect:null;
  }
  update();return;
 }
 if(mode==='move'){dx=drag.dx+ev.clientX-drag.x;dy=drag.dy+ev.clientY-drag.y;draw()}
}
canvas.onpointermove=motion;
canvas.onpointerleave=()=>{if(draft&&!drag)refreshDraft()};
canvas.onpointercancel=()=>{
 const notify=drag?.editing;
 drag=null;update();if(notify)changed();
};
canvas.onpointerup=ev=>{
 if(!drag||!ev.isPrimary)return;
 motion(ev);const {preview,x,y,editing:editedShape}=drag;drag=null;
 if(editedShape){
  if(preview)commitRegion(preview);
  else{update();changed();text('hint','区域过小或边线交叉，已保留原范围。')}
  return;
 }
 if(draft){
  const p=point(ev);if(!p.outside)addVertex(p,ev.pointerType==='touch');
  return;
 }
 if(!['add','remove'].includes(mode)||Math.hypot(ev.clientX-x,ev.clientY-y)>8)return;
 const p=point(ev),f=cur();
 if(p.outside||!inside(p))return;
 const nearest=f.points.filter(inside).map(t=>({t,d:Math.hypot(t.x-p.x,t.y-p.y)*view.s})).sort((a,b)=>a.d-b.d)[0];
 if(mode==='remove'&&(!nearest||nearest.d>15)){text('hint','请点击需要删除的点，或先放大图片。');return}
 if(mode==='add'&&nearest?.d<3){text('hint','这里已有标记，请放大后再补点。');return}
 f.history.push(f.points);
 f.points=mode==='add'?[...f.points,{x:p.x,y:p.y,manual:true}]:f.points.filter(t=>t!==nearest.t);edited();
};
$('undo').onclick=()=>{if(cur().history.length){cur().points=cur().history.pop();edited()}};
document.onkeydown=e=>{
 if($('batchInfo').open||loading||switching||!cur())return;
 if(e.key==='Escape')cancelRegion();
 if(!draft||e.target.matches('input')||calibrating()&&e.key==='Enter')return;
 if(e.key==='Enter'){e.preventDefault();finishRegion()}
 if(e.key==='Backspace'&&draft.points.length){e.preventDefault();$('undoVertex').click()}
};
async function init(){
 $('retry').hidden=true;text('model','模型下载中');$('model').className='';
 try{const name=await window.Vision.ready();$('model').className='ready';text('model','模型就绪');text('modelName',name);$('model').title=name;return true}
 catch(e){$('model').className='error';text('model','模型加载失败');$('retry').hidden=false;$('model').title=e.message;return false}
}
$('retry').onclick=()=>ready=init();
function busy(on,msg=''){
 if(!on&&cur())setQuality(cur().quality);
 loading=on;$('busy').hidden=!on;text('progress',msg);
 for(const id of ['fast','detail','frame','weight','builtin'])if($(id))$(id).disabled=on;
 if(cur())update();changed();
}
function stop(){job++;busy(false)}
$('cancel').onclick=stop;
$('pick').onclick=()=>$('file').click();
let dropped=null;
function askInterval(files=null){
 dropped=files;
 text('chooseBatch',files?'分析 '+files.length+' 张图片':'选择序列图片');
 $('batchInfo').showModal();
}
$('batch').onclick=()=>askInterval();
$('batchInfo').oncancel=()=>{dropped=null};
$('close').onclick=()=>{dropped=null;$('batchInfo').close()};
$('chooseBatch').onclick=()=>{
 if(!($('seconds').valueAsNumber>0)){$('seconds').setCustomValidity('请输入大于零的拍摄间隔');$('seconds').reportValidity();return}
 $('batchInfo').close();
 if(dropped){const files=dropped;dropped=null;load(files,$('seconds').valueAsNumber)}
 else $('files').click();
};
$('seconds').oninput=()=>$('seconds').setCustomValidity('');
for(const id of ['fast','detail'])$(id).onclick=()=>{
 if(id===quality)return;
 if(frames.some(f=>f.history.length)&&!window.confirm('切换模式会重新分析全部图片，并清空人工修正和复核状态。是否继续？'))return;
 setQuality(id);
 if(cur())load(frames.map(f=>f.file),$('interval').valueAsNumber,true);
};
function setQuality(id){
 quality=id;press('fast',id==='fast');press('detail',id==='detail');
}
async function decode(file){
 if(file.size>16*1024*1024)throw Error('单张图片不得超过 16 MiB。');
 if(!/^image\/(jpeg|png|webp)$/.test(file.type))throw Error('请选择 JPG、PNG 或 WebP 静态图片。');
 const head=new DataView(await file.slice(0,12).arrayBuffer());
 const kind=head.byteLength<12?'':head.getUint16(0)===0xffd8&&head.getUint8(2)===0xff?'image/jpeg':
  head.getUint32(0)===0x89504e47&&head.getUint32(4)===0x0d0a1a0a?'image/png':
  head.getUint32(0)===0x52494646&&head.getUint32(8)===0x57454250?'image/webp':'';
 if(kind!==file.type)throw Error('图片格式与文件内容不符，请使用真实的 JPG、PNG 或 WebP 静态图片。');
 if(file.type!=='image/jpeg'){
  const d=new DataView(await file.arrayBuffer()),png=file.type==='image/png';
  for(let i=png?8:12;i+8<=d.byteLength;){
   const tag=d.getUint32(i+(png?4:0));
   if(tag===0x6163544c||tag===0x414e494d)throw Error('不支持动画，请使用静态图片。');
   const len=d.getUint32(i+(png?0:4),!png);i+=len+(png?12:8+len%2);
  }
 }
 const image=new Image(),url=URL.createObjectURL(file);
 try{
  image.src=url;await image.decode();
  if(image.naturalWidth*image.naturalHeight>24000000)throw Error('图片超过 2400 万像素。');
  return image;
 }finally{URL.revokeObjectURL(url)}
}
async function load(files,interval=3,recompute=false){
 if(!files.length||switching)return;
 if(cur()&&(transient()||drag))tool('move');
 const id=++job,chosen=quality,framesNew=[];error();busy(true,'等待本机模型就绪…');
 try{
  if(files.length>60)throw Error('一次最多导入 60 张图片。');
  files.sort((a,b)=>a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
  if(!await ready)throw Error('模型暂不可用，请点击顶部重试后重新选图。');
  for(const [j,file] of files.entries()){
   if(id!==job)return;
   text('progress','本机分析中　'+(j+1)+' / '+files.length);
   const t=performance.now(),image=await decode(file);
   if(id!==job)return;
   if(j&&(image.naturalWidth!==framesNew[0].width||image.naturalHeight!==framesNew[0].height))throw Error('序列图片尺寸不一致，请重新选择。');
   const f=await window.Vision.detect(image,chosen);
   if(id!==job)return;
   framesNew.push({...f,name:file.name,file,image:j===(recompute?index:files.length-1)?image:null,raw:f.points.slice(),history:[],elapsed:Math.round(performance.now()-t),quality:chosen});
  }
  if(id===job)show(framesNew,interval,recompute);
 }catch(e){if(id===job)error(e.name==='EncodingError'?'图片损坏或格式异常，请重新选择。':e.message)}
 finally{if(id===job)busy(false)}
}
for(const id of ['file','files'])$(id).onchange=ev=>{
 const arr=Array.from(ev.target.files);ev.target.value='';
 if(id==='files'&&arr.length===1)return error('导入序列需要至少两张同机位图片。');
 load(arr,$('seconds').valueAsNumber);
};
document.ondragover=e=>{e.preventDefault();stage.classList.add('drag')};
document.ondragleave=e=>{if(!e.relatedTarget)stage.classList.remove('drag')};
document.ondrop=e=>{e.preventDefault();stage.classList.remove('drag');const files=[...e.dataTransfer.files];
 if(files.length>60)return error('一次最多导入 60 张图片。');
 if(files.length>1)askInterval(files);else load(files)};
function pause(){
 playing=false;clearTimeout(playTimer);
 text('play','播放');press('play',false);
}
function schedule(){
 if(playing)playTimer=setTimeout(()=>jump(index+1,true),1000);
}
$('play').onclick=()=>{
 if(playing){pause();update();changed();return}
 tool('move');playing=true;press('play',true);text('play','暂停');update();changed();
 if(index===frames.length-1)jump(0,true);else schedule();
};
async function jump(i,auto=false){
 if(loading||switching||!frames[i])return;
 if(!auto)pause();
 const id=++job,f=frames[i];
 try{
  const img=f.image||await decode(f.file);
  if(id!==job||auto&&!playing)return;
  if(cur()!==f){cur().image=null;heatCache=null}
  f.image=img;index=i;review=false;
  if(!auto||i===frames.length-1)tool('move');else update();
  $('frame').value=i+1;text('position',(i+1)+' / '+frames.length);
  drawChart();changed();schedule();
 }catch(e){
  if(id!==job)return;
  pause();update();$('frame').value=index+1;error('读取序列图片失败，请重新导入。');
 }
}
$('frame').oninput=e=>jump(+e.target.value-1);
$('prev').onclick=()=>jump(index-1);$('next').onclick=()=>jump(index+1);
$('export').onclick=()=>{
 const f=cur(),{raw,n,a,limits,level,source,note,layer}=summary;
 const lines=['街区客流研判报告',new Date().toLocaleString('zh-CN'),'模型 '+f.model+'　'+(f.quality==='fast'?'快速':'精细')+'　推理 '+f.ms+' ms　含解码 '+f.elapsed+' ms',f.name+'　第 '+(index+1)+' / '+frames.length+' 张',review?'当前画面已人工复核':'待人工复核',roi?(roi.vertices?'多边形外接框':'矩形选区')+'（原图左上角 x、y、宽、高，单位像素） '+[roi.x,roi.y,roi.w,roi.h].map(n2).join('，'):'全图','计数方式 ZIP 密度估计，标记点含检测人头和格内估计点','原始人数 '+raw+'　修正人数 '+n+'　疑点 '+$('doubt').textContent,'画面占比 '+$('coverage').textContent+'　面积来源 '+source,'面积 '+(a>0?(calibration?$('measuredArea').textContent:Number(a.toPrecision(12)))+' m²':'未确定')+'　密度 '+$('density').textContent+' 人/m²',
  limits?'黄、橙、红起始密度 '+limits.join('、')+' 人/m²':thresholdError,
  '区域平均预警　'+level+'（按区域修正人数 ÷ 地面面积计算）'];
 if(!$('heat').checked)lines.push('热力图已关闭。');
 else if(!a)lines.push('热力图仅表示相对聚集度，未按阈值着色。');
 else if(!layer)lines.push('热力图暂停着色，请检查阈值、面积和选区。');
 else lines.push('热力图按局部密度估算值分级，与平均预警共用阈值。低于黄色起点为蓝色，达到各级起点即升档。',
  calibration?'局部面积按地面标定换算。':'手填面积按画面均摊，未校正透视。');
 if(calibration)lines.push('四角地面标定 · '+note,
  '参考四角（原图像素 x,y） '+calibration.points.map(p=>'('+n2(p.x)+','+n2(p.y)+')').join(' → '),
  '①→② '+calibration.widthM+' 米　②→③ '+calibration.heightM+' 米');
 if(roi){
  lines.push('全图修正人数 '+f.points.length+'　按标记点计入选区，含边界。');
  if(roi.vertices)lines.push('选区顶点（原图 '+f.width+'×'+f.height+'，像素 x,y） '+roi.vertices.map(p=>'('+n2(p.x)+','+n2(p.y)+')').join(' → '));
 }
 if(!raw)lines.push('未检出，请核实，不代表现场无人。');
 if(f.fallback)lines.push('当前设备未启用并行线程。');
 if(frames.length>1)lines.push((roi?'选区':'全图')+'序列　间隔 '+$('interval').value+' 秒　进出线高度 '+$('height').value+'%','向下进入 '+(out.entered??'—')+'　向上离开 '+(out.exited??'—'),out.flowNote,...frames.map(t=>t.name+(roi?'　区内修正人数 '+t.points.filter(inside).length:'')+'　全图修正人数 '+t.points.length));
 else lines.push('单张图片不估计进出。');
 const record=window.AgentReview?.report?.();
 if(typeof record==='string'&&record.trim())lines.push('',record,'');
 lines.push('初始阈值需按现场调整。结果仅供提示，不自动决策。');
 const link=document.createElement('a');link.href=URL.createObjectURL(new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/plain;charset=utf-8'}));link.download='街区客流研判报告.txt';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),3000);
};

async function switchModel(file){
 if(loading||switching)return;
 if(cur())tool('move');
 switching=true;job++;error();update();changed();
 for(const id of ['weight','builtin','pick','batch','fast','detail','retry'])$(id).disabled=true;
 text('model','模型切换中');
 try{
  await ready;
  const name=await(file?window.Vision.loadLocal(file):window.Vision.reset());
  ready=Promise.resolve(true);text('modelName',name);$('model').title=name;
  $('model').className='ready';$('retry').hidden=true;clear();
 }catch(e){error(e.message);$('problem').scrollIntoView({block:'center'})}
 finally{
  text('model',$('retry').hidden?'模型就绪':'模型加载失败');
  for(const id of ['weight','builtin','pick','batch','fast','detail','retry'])$(id).disabled=false;
  switching=false;update();changed();
 }
}
$('weight').onclick=()=>$('onnx').click();
$('onnx').onchange=e=>{if(e.target.files[0])switchModel(e.target.files[0]);e.target.value=''};
$('builtin').onclick=()=>switchModel();
clear();ready=init();
})();
