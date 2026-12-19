// 仅转发白名单统计字段。原图、文件名及用户输入的任意文本均不进入模型对话。
const MODEL = 'qwen4-max';
const ENDPOINT = 'https://llm.markyin.com/v1/chat/completions';
const LIMIT = 8192;

function reply(status, data) {
  return Response.json(data, {status, headers: {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin'
  }});
}

function check(condition) {
  if (!condition) throw new Error('invalid');
}

function exact(obj, fields) {
  const keys = fields.split(' ');
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k)));
}

const count = n => Number.isSafeInteger(n) && n >= 0;
const nonnegative = n => Number.isFinite(n) && n >= 0;

function prompt(data) {
  exact(data, 'summary history');
  const {summary: s, history} = data;
  exact(s, 'raw corrected doubts region area thresholds quality frames');
  check([s.raw, s.corrected, s.doubts, s.frames].every(count) && s.frames >= 1 && s.frames <= 60);
  check(typeof s.region === 'boolean' && ['fast', 'detail'].includes(s.quality));
  check(s.area === null || (Number.isFinite(s.area) && s.area > 0));
  const limits = s.thresholds;
  check(limits === null || (Array.isArray(limits) && limits.length === 3 &&
    limits.every(Number.isFinite) && 0 < limits[0] && limits[0] < limits[1] && limits[1] < limits[2]));
  check(Array.isArray(history) && history.length <= 3);
  const allowed = new Set(['recount', 'inspect']);
  if (s.area !== null && limits !== null) allowed.add('density');
  for (const h of history) {
    check(allowed.delete(h?.tool));
    if (h.tool === 'density') {
      exact(h, 'tool density level margin');
      check([h.density, h.margin].every(v => v === null || nonnegative(v)));
      check(h.level === null || (count(h.level) && h.level <= 3));
    } else {
      exact(h, 'tool before after');
      check(count(h.before) && count(h.after));
    }
  }
  if (history.length) allowed.add('finish');
  const instructions = [
    '你是街区客流计数复核助手。请依据实际统计选择下一步，只输出一个 JSON 对象，字段为 action 和 reason。',
    'raw 原始人数，corrected 修正人数，doubts 疑点数，region 是否选区，area 实际平方米，thresholds 每平方米预警阈值。',
    '首步优先视觉复测。recount 切换快速或精细模式全图重算，inspect 裁切重扫最需复核的局部，density 核算密度及距最近阈值的差值。',
    'history 为已完成工具记录。before 和 after 仅代表相应工具复测前后人数。看复测结果是否一致，再决定是否继续。证据足够时选择 finish 结束并提醒人工复核。',
    'reason 只写复核建议及目的。只用一句中文，最多60字，不含任何数字、中文数词、数量或百分比。缺面积或阈值可提醒补齐。',
    '疑点数量不是人数差异，严禁将疑点当成误差。禁止比较疑点数与密度阈值，不可声称看到原图、编造结果、判定安全或下达处置指令。',
    'action 必须是以下选项之一：' + [...allowed].join('、')
  ].join('\n');
  return {allowed, messages: [
    {role:'system', content:instructions},
    {role:'user', content:JSON.stringify(data)}
  ]};
}

async function readJSON(message, limit) {
  check(message.body && Number(message.headers.get('Content-Length') || 0) <= limit);
  const reader = message.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let size = 0, text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= limit);
      text += decoder.decode(value, {stream:true});
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function step(request, env) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return reply(415, {error:'仅支持 JSON。'});
  if (Number(request.headers.get('Content-Length')) > LIMIT)
    return reply(413, {error:'研判摘要过长。'});
  let input;
  try {
    input = prompt(await readJSON(request, LIMIT));
  } catch {
    return reply(400, {error:'请检查研判摘要字段和工具记录。'});
  }
  if (!env.SAIG_API_KEY) return reply(503, {error:'竞赛模型尚未配置。'});
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch(ENDPOINT, {
      method:'POST', redirect:'manual', signal:controller.signal,
      headers:{
        'Content-Type':'application/json', Accept:'application/json',
        'User-Agent':'StreetFlow-SAIG/1.0', Authorization:'Bearer ' + env.SAIG_API_KEY
      },
      body:JSON.stringify({model:MODEL, messages:input.messages, temperature:0, stream:false, max_tokens:1200})
    });
    if (response.status >= 300 && response.status < 400)
      return reply(502, {error:'竞赛模型服务返回重定向，已拒绝跟随。', diagnostic:'RedirectBlocked'});
    if (!response.ok) return reply(502, {error:'竞赛模型服务返回 HTTP ' + response.status + '，请检查服务状态。', diagnostic:'UpstreamHTTP'});
    try {
      const answer = await readJSON(response, 256 * 1024);
      if (answer?.model !== MODEL)
        return reply(502, {error:'竞赛模型响应缺少模型标识或与请求不符，已停止复核。'});
      const completion = answer.choices?.[0];
      const content = completion?.message?.content;
      check(typeof content === 'string' && completion.finish_reason !== 'length');
      const result = JSON.parse(content);
      exact(result, 'action reason');
      check(input.allowed.has(result.action) && typeof result.reason === 'string');
      let reason = result.reason.trim();
      check(reason.length <= 120 && /[一-鿿]/u.test(reason) && !/[\u0000-\u001f]/u.test(reason));
      if (/[0-9０-９%％]|[零〇一二三四五六七八九十百千万亿两]+\s*(?:人|名|个|处|点|次|张|位|米|平方米|级|帧|倍|成|秒|分钟|分之)|(?:为|有|约|等于|超过|低于|高于|达到|相差|差值|误差|差异|共计|总计|[=：:])\s*[零〇一二三四五六七八九十百千万亿两]+(?!致|步)|安全|风险|危险|可控|达标|正常|无需|放心|已确认|已修正|已完成|已排除|误差为|差异为|疏散|封闭|限流|放行|解除|处置|疏导|报警/u.test(reason))
        reason = '模型理由含数值或越界表述，已隐藏。请人工核实工具结果。';
      return reply(200, {action:result.action, reason, model:MODEL});
    } catch {
      if (controller.signal.aborted) throw new Error('timeout');
      return reply(502, {error:'竞赛模型返回的 JSON 或工具选择无效，请重试。'});
    }
  } catch (error) {
    const diagnostic = ['TypeError','NetworkError','AbortError','TimeoutError','SyntaxError'].includes(error?.name)
      ? error.name : 'FetchError';
    return controller.signal.aborted ? reply(504, {error:'竞赛模型响应超时，请重试。', diagnostic:'TimeoutError'})
      : reply(502, {error:'无法连接竞赛模型服务。', diagnostic});
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    const origin = request.headers.get('Origin');
    const site = request.headers.get('Sec-Fetch-Site');
    if ((site && site !== 'same-origin') || ((origin !== null || request.method === 'POST') && origin !== url.origin))
      return reply(403, {error:'仅接受同源请求。'});
    if (url.pathname === '/api/agent/status' && request.method === 'GET') {
      const available = Boolean(env.SAIG_API_KEY);
      return reply(200, {available, local:false, model:MODEL, ...(!available && {message:'竞赛模型尚未配置。'})});
    }
    if (url.pathname === '/api/agent/step' && request.method === 'POST') return step(request, env);
    return reply(404, {error:'接口或请求方式错误。'});
  }
};
