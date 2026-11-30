/**
 * Phucboo Agents - máy chủ tải video (Cloudflare Worker, miễn phí)
 * ------------------------------------------------------------------
 *   GET /resolve?url=<link TikTok hoặc Facebook>   -> JSON thông tin video + các link tải
 *   GET /download?src=<link media>&name=<tên file> -> tải file về (đặt sẵn tên file)
 *   POST /mcp/higgsfield  -> MCP server tạo ảnh / video bằng Higgsfield API
 *   ANY  /mcp/atlassian   -> cầu nối tới Jira/Confluence MCP (đổi token sang Basic auth)
 *   GET  /news            -> tin mới nhất từ RSS (miễn phí), đã chấm mức quan trọng 1–5
 *   POST /ai/chat         -> chat miễn phí bằng Cloudflare Workers AI (cần binding Workers AI tên AI)
 *   GET  /telegram/setup?key=ALERT_KEY  -> xem chat_id Telegram
 *   GET  /telegram/test?key=ALERT_KEY   -> gửi tin thử
 *   CRON mỗi phút         -> quét tin, có tin quan trọng mới thì bắn Telegram
 *
 * Biến môi trường (tuỳ chọn, đặt trong Settings > Variables của Worker):
 *   COBALT_API_URL  = địa chỉ instance cobalt của bạn (cho YouTube), ví dụ https://cobalt.ten-ban.com
 *   COBALT_API_KEY  = (tuỳ chọn) API key nếu instance cobalt bật xác thực (Secret)
 *   ALLOWED_ORIGINS = https://dinhtanphuc.github.io
 *     -> chỉ website của bạn được gọi /resolve. Bỏ trống = cho phép mọi nơi.
 *   HF_KEY        = <Higgsfield API key ID>:<Higgsfield API key secret>   (Secret)
 *   HF_MCP_TOKEN  = chuỗi bí mật tự đặt, website dùng để gọi /mcp/higgsfield (Secret)
 *   TELEGRAM_BOT_TOKEN = token bot lấy từ @BotFather (Secret)
 *   TELEGRAM_CHAT_ID   = chat_id của bạn (xem /telegram/setup)
 *   ALERT_KEY          = mật khẩu tự đặt cho các trang /telegram/* (Secret)
 *   ALERT_MIN_SCORE    = mức quan trọng tối thiểu để báo (mặc định 5)
 *   ANTHROPIC_API_KEY  = (tuỳ chọn) để Claude Haiku lọc lại và tóm tắt tiếng Việt trước khi báo (Secret)
 *   Binding KV tên NEWS_KV (bắt buộc cho Telegram, để không báo trùng)
 *   Binding Workers AI tên AI (cho agent miễn phí). FREE_MODEL để đổi model (mặc định Gemma 4 26B)
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Chỉ cho phép tải từ các máy chủ media này, tránh bị lợi dụng làm proxy tự do
const ALLOWED_MEDIA = [
  /(^|\.)tikwm\.com$/, /(^|\.)tiktokcdn(-[a-z]+)?\.com$/, /(^|\.)tiktokv\.com$/,
  /(^|\.)tiktok\.com$/, /(^|\.)byteoversea\.com$/, /(^|\.)ibyteimg\.com$/,
  /(^|\.)muscdn\.com$/, /(^|\.)fbcdn\.net$/
];

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAlerts(env));
  },

  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim()).filter(Boolean);
    const anyOrigin = allowed.includes('*');
    const cors = {
      'Access-Control-Allow-Origin': anyOrigin ? '*' : (allowed.includes(origin) ? origin : allowed[0]),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Expose-Headers': 'Content-Disposition, Content-Length',
      'Vary': 'Origin'
    };
    const json = (data, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    });

    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    const url = new URL(request.url);
    // Các route MCP được Claude API gọi từ máy chủ Anthropic (không qua trình duyệt)
    if (url.pathname === '/mcp/higgsfield') return higgsfieldMcp(request, env);
    if (url.pathname === '/mcp/atlassian') return atlassianProxy(request);
    if (url.pathname === '/ai/chat') return freeChat(request, env, cors, origin, allowed, anyOrigin);

    if (request.method !== 'GET') return json({ ok: false, code: 'METHOD' }, 405);
    try {
      if (url.pathname === '/news') {
        const cache = caches.default;
        const key = new Request('https://cache.local/news-v1');
        const hit = await cache.match(key);
        let data;
        if (hit) data = await hit.json();
        else {
          data = await collectNews(FEEDS);
          ctx.waitUntil(cache.put(key, new Response(JSON.stringify(data), { headers: { 'Cache-Control': 'max-age=50', 'Content-Type': 'application/json' } })));
        }
        return json({ ok: true, ...data });
      }
      if (url.pathname === '/telegram/setup' || url.pathname === '/telegram/test') {
        if (!env.ALERT_KEY || url.searchParams.get('key') !== env.ALERT_KEY) return json({ ok: false, code: 'FORBIDDEN' }, 403);
        if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'Chưa đặt TELEGRAM_BOT_TOKEN' }, 400);
        if (url.pathname === '/telegram/setup') {
          const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/getUpdates`);
          const j = await r.json();
          const chats = [...new Map((j.result || []).map(u => (u.message || u.channel_post || {}).chat).filter(Boolean)
            .map(c => [c.id, { chat_id: c.id, name: c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username }])).values()];
          return json({ ok: true, hint: 'Copy chat_id vào biến TELEGRAM_CHAT_ID. Không thấy gì? Nhắn /start cho bot rồi tải lại trang này.', chats });
        }
        const sent = await tgSend(env, '✅ Phucboo Agents: Telegram đã kết nối. Tin quan trọng sẽ được báo ở đây.');
        return json({ ok: sent, note: sent ? 'Đã gửi' : 'Kiểm tra TELEGRAM_CHAT_ID' });
      }
      if (url.pathname === '/resolve') {
        if (!anyOrigin && origin && !allowed.includes(origin)) return json({ ok: false, code: 'FORBIDDEN' }, 403);
        const target = (url.searchParams.get('url') || '').trim();
        const platform = detect(target);
        if (!platform) return json({ ok: false, code: 'UNSUPPORTED' }, 400);
        const data = platform === 'tiktok' ? await tiktok(target)
          : platform === 'youtube' ? await youtube(target, env, url.searchParams.get('q'))
          : await facebook(target);
        return json({ ok: true, ...data });
      }

      if (url.pathname === '/download') {
        const src = url.searchParams.get('src') || '';
        let host;
        try { host = new URL(src).hostname; } catch { return json({ ok: false, code: 'BAD_SRC' }, 400); }
        if (!ALLOWED_MEDIA.some(re => re.test(host))) return json({ ok: false, code: 'BAD_SRC' }, 403);
        const name = safeName(url.searchParams.get('name') || 'video.mp4');
        const up = await fetch(src, {
          redirect: 'follow',
          headers: {
            'User-Agent': UA,
            'Referer': host.includes('fbcdn') ? 'https://www.facebook.com/' : 'https://www.tiktok.com/'
          }
        });
        if (!up.ok) return json({ ok: false, code: 'EXPIRED', status: up.status }, 502);
        const h = new Headers(cors);
        h.set('Content-Type', up.headers.get('Content-Type') || 'application/octet-stream');
        const len = up.headers.get('Content-Length');
        if (len) h.set('Content-Length', len);
        const ascii = name.replace(/[^\x20-\x7E]/g, '_');
        h.set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
        h.set('Cache-Control', 'no-store');
        return new Response(up.body, { status: 200, headers: h });
      }

      return json({ ok: true, service: 'phucboo-video', endpoints: ['/resolve?url=', '/download?src=&name='] });
    } catch (e) {
      return json({ ok: false, code: e.code || 'FAILED', message: String(e.message || e) }, 502);
    }
  }
};

function detect(u) {
  let h;
  try { h = new URL(u).hostname.toLowerCase(); } catch { return null; }
  if (/(^|\.)(tiktok\.com|douyin\.com)$/.test(h)) return 'tiktok';
  if (/(^|\.)(facebook\.com|fb\.watch|fb\.com)$/.test(h)) return 'facebook';
  if (/(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(h)) return 'youtube';
  return null;
}

function fail(code, message) { return Object.assign(new Error(message || code), { code }); }

/* ---------------- TikTok (qua TikWM, trả về bản gốc không logo) ---------------- */
async function tiktok(link) {
  const res = await fetch('https://www.tikwm.com/api/', {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: new URLSearchParams({ url: link, hd: '1' })
  });
  let j;
  try { j = await res.json(); } catch { throw fail('TIKTOK_FAIL'); }
  if (j.code !== 0 || !j.data) {
    throw fail(/limit/i.test(j.msg || '') ? 'RATE_LIMIT' : 'TIKTOK_FAIL', j.msg);
  }
  const d = j.data;
  const abs = p => !p ? null : (/^https?:/.test(p) ? p : 'https://www.tikwm.com' + p);
  const items = [];
  if (Array.isArray(d.images) && d.images.length) {
    d.images.forEach((im, i) => items.push({ kind: 'image', index: i + 1, url: abs(im), ext: 'jpg' }));
  } else {
    if (d.hdplay) items.push({ kind: 'video_hd', url: abs(d.hdplay), size: d.hd_size || null, ext: 'mp4' });
    if (d.play && d.play !== d.hdplay) items.push({ kind: 'video', url: abs(d.play), size: d.size || null, ext: 'mp4' });
    if (d.wmplay) items.push({ kind: 'video_wm', url: abs(d.wmplay), size: d.wm_size || null, ext: 'mp4' });
  }
  if (d.music) items.push({ kind: 'audio', url: abs(d.music), ext: 'mp3' });
  if (!items.length) throw fail('TIKTOK_FAIL');
  return {
    platform: 'tiktok',
    id: String(d.id || ''),
    title: d.title || '',
    author: (d.author && (d.author.nickname || d.author.unique_id)) || '',
    cover: abs(d.origin_cover || d.cover),
    duration: d.duration || null,
    items
  };
}

/* ---------------- Facebook (chỉ video công khai) ---------------- */
async function facebook(link) {
  const res = await fetch(link, {
    redirect: 'follow',
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,vi;q=0.8',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none'
    }
  });
  const html = await res.text();
  const pick = (...patterns) => {
    for (const re of patterns) { const m = html.match(re); if (m) return unescapeJson(m[1]); }
    return null;
  };
  const hd = pick(/"browser_native_hd_url":"([^"]+)"/, /"playable_url_quality_hd":"([^"]+)"/, /hd_src(?:_no_ratelimit)?:"([^"]+)"/);
  const sd = pick(/"browser_native_sd_url":"([^"]+)"/, /"playable_url":"([^"]+)"/, /sd_src(?:_no_ratelimit)?:"([^"]+)"/);
  if (!hd && !sd) throw fail('FB_NOT_FOUND');
  const meta = prop => {
    const m = html.match(new RegExp(`<meta[^>]+property="${prop}"[^>]+content="([^"]*)"`, 'i'));
    return m ? decodeEntities(m[1]) : '';
  };
  const items = [];
  if (hd) items.push({ kind: 'video_hd', url: hd, ext: 'mp4' });
  if (sd && sd !== hd) items.push({ kind: 'video', url: sd, ext: 'mp4' });
  const idMatch = link.match(/(?:videos\/|v=|reel\/|watch\/\?v=)(\d+)/);
  return {
    platform: 'facebook',
    id: idMatch ? idMatch[1] : '',
    title: meta('og:title'),
    author: '',
    cover: meta('og:image') || null,
    duration: null,
    items
  };
}

function unescapeJson(s) {
  try { return JSON.parse('"' + s + '"'); } catch { return s.replace(/\\\//g, '/'); }
}
function decodeEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
function safeName(n) {
  return n.replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 120) || 'video.mp4';
}

/* =====================================================================
 * Cầu nối Jira / Confluence (Atlassian Rovo MCP)
 * Claude API chỉ gửi được "Authorization: Bearer <token>".
 *   token = "basic:<base64(email:api_token)>"  -> chuyển thành Basic auth
 *   token khác (API key service account)       -> giữ nguyên Bearer
 * ===================================================================== */
const ATLASSIAN_MCP = 'https://mcp.atlassian.com/v1/mcp';

async function atlassianProxy(request) {
  const headers = new Headers();
  for (const [k, v] of request.headers) {
    const key = k.toLowerCase();
    if (['host', 'content-length', 'cf-connecting-ip', 'x-forwarded-for', 'x-real-ip'].includes(key) || key.startsWith('cf-')) continue;
    headers.set(k, v);
  }
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m) {
    const token = m[1].trim();
    headers.set('Authorization', token.startsWith('basic:') ? 'Basic ' + token.slice(6) : 'Bearer ' + token);
  }
  const init = { method: request.method, headers, redirect: 'follow' };
  if (!['GET', 'HEAD'].includes(request.method)) init.body = request.body;
  const up = await fetch(ATLASSIAN_MCP, init);
  const out = new Headers(up.headers);
  out.delete('content-encoding');
  out.delete('content-length');
  return new Response(up.body, { status: up.status, headers: out });
}

/* =====================================================================
 * MCP server Higgsfield (tối giản, không lưu phiên)
 * ===================================================================== */
const HF_API = 'https://api.higgsfield.ai';
const CAMERA_MOVES = ['static-shot', 'dolly-in', 'dolly-out', 'tracking', 'side-tracking', 'handheld', 'crane-up', 'crane-down', 'pan-left', 'pan-right', 'tilt-up', 'tilt-down', 'slow-zoom-in', 'slow-zoom-out', 'drone-orbit', 'arc-left', 'arc-right', 'whip-pan', 'dolly-zoom', 'aerial-pullback', 'rack-focus', 'pov', 'bullet-time', 'helicopter-shot', 'truck-left', 'truck-right', 'slider-left', 'slider-right', 'crush-zoom', 'robot-arm', 'snorricam', 'pedestal-up', 'pedestal-down'];
const GENRES = ['epic', 'drama', 'noir', 'comedy', 'horror', 'action'];

const HF_TOOLS = [
  {
    name: 'generate_image',
    description: 'Generate an image with Higgsfield. Waits up to ~60s and returns image URLs. model "grok" (default, supports aspect_ratio, 2k and up to 10 reference images for editing) or "soul" (Higgsfield Soul v2, photorealistic, prompt only).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed English prompt.' },
        model: { type: 'string', enum: ['grok', 'soul'], default: 'grok' },
        aspect_ratio: { type: 'string', enum: ['auto', '1:1', '1:2', '2:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'], default: 'auto' },
        resolution: { type: 'string', enum: ['1k', '2k'], default: '1k' },
        image_urls: { type: 'array', items: { type: 'string' }, maxItems: 10, description: 'Optional public reference image URLs (grok only).' }
      },
      required: ['prompt']
    }
  },
  {
    name: 'generate_video',
    description: 'Generate a cinematic video with Higgsfield Cinema Studio 4.0 (text-to-video, or reference-to-video when image_urls given). Costs credits per second. Waits up to ~50s; if not finished, returns request_id to check later with check_generation.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Detailed English shot description. Spoken lines may be in Vietnamese in quotes.' },
        duration: { type: 'integer', minimum: 4, maximum: 30, default: 5 },
        aspect_ratio: { type: 'string', enum: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'], default: '9:16' },
        resolution: { type: 'string', enum: ['480p', '720p'], default: '720p' },
        generate_audio: { type: 'boolean', default: true },
        camera_movement: { type: 'string', enum: CAMERA_MOVES },
        genre: { type: 'string', enum: GENRES },
        image_urls: { type: 'array', items: { type: 'string' }, maxItems: 30, description: 'Optional public reference image URLs.' }
      },
      required: ['prompt']
    }
  },
  {
    name: 'check_generation',
    description: 'Check status of a Higgsfield request and return output URLs when completed.',
    inputSchema: { type: 'object', properties: { request_id: { type: 'string' } }, required: ['request_id'] }
  },
  {
    name: 'generate_custom',
    description: 'Advanced: call any Higgsfield model endpoint by model_id (e.g. "higgsfield/ads-studio/v1.0") with its documented JSON params. Use only when the user names a specific model.',
    inputSchema: {
      type: 'object',
      properties: { model_id: { type: 'string' }, params: { type: 'object' } },
      required: ['model_id', 'params']
    }
  }
];

async function higgsfieldMcp(request, env) {
  const rpcHeaders = { 'Content-Type': 'application/json' };
  if (request.method === 'GET') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  if (request.method === 'DELETE') return new Response(null, { status: 200 });
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  if (env.HF_MCP_TOKEN) {
    const auth = request.headers.get('Authorization') || '';
    if (auth !== 'Bearer ' + env.HF_MCP_TOKEN) return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: rpcHeaders });
  }

  let body;
  try { body = await request.json(); } catch { return rpcError(null, -32700, 'Parse error'); }
  const batch = Array.isArray(body) ? body : [body];
  const results = [];
  for (const msg of batch) {
    if (!msg || msg.id === undefined || msg.id === null) continue; // notification
    results.push(await handleRpc(msg, env));
  }
  if (!results.length) return new Response(null, { status: 202 });
  return new Response(JSON.stringify(Array.isArray(body) ? results : results[0]), { headers: rpcHeaders });
}

function rpcError(id, code, message) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), { headers: { 'Content-Type': 'application/json' } });
}

async function handleRpc(msg, env) {
  const reply = result => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'phucboo-higgsfield', version: '1.0.0' }
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: HF_TOOLS });
    case 'tools/call': {
      const name = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      try {
        const data = await runHfTool(name, args, env);
        return reply({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
      } catch (e) {
        return reply({ isError: true, content: [{ type: 'text', text: 'Error: ' + (e.message || e) }] });
      }
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } };
  }
}

async function hf(path, init, env) {
  if (!env.HF_KEY) throw new Error('Worker chưa có biến HF_KEY (Higgsfield key_id:key_secret).');
  const res = await fetch(HF_API + path, {
    ...init,
    headers: { 'Authorization': 'Key ' + env.HF_KEY, 'Content-Type': 'application/json', ...(init && init.headers) }
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) {
    const d = data && data.detail;
    const msg = typeof d === 'string' ? d : (d && d.message) || JSON.stringify(data).slice(0, 400);
    const hint = { 401: 'sai key', 403: 'hết số dư hoặc key bị khoá', 404: 'model không có cho tài khoản này', 422: 'tham số không hợp lệ', 429: 'hàng đợi đầy, thử lại sau' }[res.status] || '';
    throw new Error(`Higgsfield ${res.status}${hint ? ' (' + hint + ')' : ''}: ${msg}`);
  }
  return data;
}

function summarize(d) {
  const out = { request_id: d.request_id, status: d.status };
  if (d.images) out.images = d.images.map(i => i.url);
  if (d.video) out.video = d.video.url;
  if (d.audio) out.audio = d.audio.url;
  if (d.error) out.error = d.error;
  if (d.errors && d.errors.length) out.errors = d.errors;
  if (d.expires_at) out.expires_at = d.expires_at;
  if (d.status === 'nsfw') out.note = 'Bị bộ lọc nội dung từ chối, không tính phí.';
  if (d.status === 'queued' || d.status === 'in_progress') out.note = 'Chưa xong. Gọi check_generation với request_id này sau ít phút.';
  return out;
}

async function submitAndWait(modelId, params, env, waitMs) {
  const sub = await hf('/' + modelId, {
    method: 'POST',
    body: JSON.stringify(params),
    headers: { 'Idempotency-Key': crypto.randomUUID() }
  }, env);
  const id = sub.request_id;
  const deadline = Date.now() + waitMs;
  let delay = 2000, last = sub;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, delay));
    last = await hf(`/requests/${id}/status`, { method: 'GET' }, env);
    if (['completed', 'failed', 'nsfw', 'canceled'].includes(last.status)) break;
    delay = Math.min(delay * 1.5, 8000);
  }
  return summarize({ ...last, request_id: id });
}

function clean(obj) {
  const o = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && !(Array.isArray(v) && !v.length)) o[k] = v;
  return o;
}

async function runHfTool(name, a, env) {
  if (name === 'generate_image') {
    if (a.model === 'soul') return submitAndWait('higgsfield-ai/soul/v2/standard', { prompt: a.prompt }, env, 60000);
    return submitAndWait('xai/grok-imagine-image-2.0', clean({
      prompt: a.prompt, aspect_ratio: a.aspect_ratio || 'auto', resolution: a.resolution || '1k',
      quality: 'medium', image_urls: a.image_urls
    }), env, 60000);
  }
  if (name === 'generate_video') {
    return submitAndWait('higgsfield/cinema-studio/4.0', clean({
      prompt: a.prompt,
      duration: Math.max(4, Math.min(30, parseInt(a.duration || 5, 10))),
      aspect_ratio: a.aspect_ratio || '9:16',
      resolution: a.resolution || '720p',
      generate_audio: a.generate_audio !== false,
      camera_movement: CAMERA_MOVES.includes(a.camera_movement) ? a.camera_movement : undefined,
      genre: GENRES.includes(a.genre) ? a.genre : undefined,
      image_urls: a.image_urls
    }), env, 50000);
  }
  if (name === 'check_generation') {
    const d = await hf(`/requests/${encodeURIComponent(a.request_id)}/status`, { method: 'GET' }, env);
    return summarize({ ...d, request_id: a.request_id });
  }
  if (name === 'generate_custom') {
    if (!/^[a-z0-9\-]+(\/[a-z0-9.\-]+)+$/i.test(a.model_id || '')) throw new Error('model_id không hợp lệ');
    return submitAndWait(a.model_id, a.params || {}, env, 50000);
  }
  throw new Error('Unknown tool: ' + name);
}

/* =====================================================================
 * TIN TỨC MIỄN PHÍ TỪ RSS + CHẤM MỨC QUAN TRỌNG
 * ===================================================================== */
const GN = q => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
// cat: crypto | macro | geo | fed ; fast: nguồn quét mỗi phút để báo Telegram
const FEEDS = [
  { name: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_monetary.xml', cat: 'fed', boost: 1, fast: true },
  { name: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_all.xml', cat: 'fed' },
  { name: 'Fed speeches', url: 'https://www.federalreserve.gov/feeds/speeches.xml', cat: 'fed' },
  { name: 'Google News', url: GN('"Federal Reserve" OR FOMC OR Powell OR "interest rate" when:1d'), cat: 'macro', fast: true },
  { name: 'Google News', url: GN('CPI OR inflation OR "jobs report" OR payrolls OR tariffs when:1d'), cat: 'macro', fast: true },
  { name: 'Google News', url: GN('bitcoin OR ethereum OR crypto when:1d'), cat: 'crypto', fast: true },
  { name: 'Google News', url: GN('war OR missile OR invasion OR sanctions OR ceasefire when:1d'), cat: 'geo', fast: true },
  { name: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', cat: 'crypto' },
  { name: 'Cointelegraph', url: 'https://cointelegraph.com/rss', cat: 'crypto' },
  { name: 'Decrypt', url: 'https://decrypt.co/feed', cat: 'crypto' },
  { name: 'CNBC Economy', url: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258', cat: 'macro' },
  { name: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', cat: 'geo' },
  { name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml', cat: 'geo' }
];

const RULES = [
  [5, /\b(rate hike|hikes? (interest )?rates?|raises? (interest )?rates?|rate cut|cuts? (interest )?rates?|lowers? (interest )?rates?|emergency (rate|meeting|cut)|fomc statement|holds? rates? (steady|unchanged)|keeps? rates? unchanged)\b/i],
  [5, /\b(declares? war|invasion|invades|nuclear (strike|attack|test)|missile strikes? on|launch(es|ed)? (missiles|strikes)|martial law|coup)\b/i],
  [5, /\b(hack(ed)?|exploit(ed)?|drained|insolven\w*|bankrupt\w*|halts? withdrawals|depeg\w*|collapses?)\b/i],
  [5, /\b(etf (approval|approved|rejects?|rejected)|sec (approves|sues|charges)|bans? (bitcoin|crypto))\b/i],
  [4, /\b(cpi|inflation|pce|nonfarm|payrolls|jobs report|gdp|unemployment rate)\b/i],
  [4, /\b(powell|fomc|fed chair|fed governor|ecb|lagarde|bank of japan|boj|treasury yields?)\b/i],
  [4, /\b(tariffs?|sanctions?|ceasefire|airstrikes?|strait of hormuz|opec\+?|trade war)\b/i],
  [4, /\b(liquidat\w+|plunges?|crash(es|ed)?|soars?|surges?|all-time high|record high|tumbles?)\b/i],
  [3, /\b(bitcoin|btc|ether(eum)?|eth|crypto\w*|stablecoins?|blackrock|etf)\b/i]
];
const ASSETS = [['BTC', /\b(bitcoin|btc)\b/i], ['ETH', /\b(ether(eum)?|eth)\b/i], ['SOL', /\bsol(ana)?\b/i], ['XRP', /\b(xrp|ripple)\b/i], ['USD', /\b(dollar|dxy|fed|fomc|treasury)\b/i], ['OIL', /\b(oil|brent|opec)\b/i], ['GOLD', /\bgold\b/i]];

function scoreItem(it, feed) {
  const text = it.title + ' ' + it.summary.slice(0, 200);
  let sc = 1;
  for (const [v, re] of RULES) if (v > sc && re.test(text)) sc = v;
  if (feed.boost && sc >= 3) sc += feed.boost;
  return Math.min(5, sc);
}

function decodeXml(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
function hashId(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }

function parseFeed(xml, feed, max) {
  const out = [];
  const re = /<(item|entry)[\s>][\s\S]*?<\/\1>/gi;
  let m;
  while ((m = re.exec(xml)) && out.length < max) {
    const b = m[0];
    const get = tag => { const r = b.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i')); return r ? decodeXml(r[1]) : ''; };
    let link = get('link');
    if (!link) { const r = b.match(/<link[^>]*href="([^"]+)"/i); link = r ? r[1] : ''; }
    let title = get('title');
    const source = get('source') || feed.name;
    if (source !== feed.name && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    const dateStr = get('pubDate') || get('updated') || get('published') || get('dc:date');
    const t = Date.parse(dateStr);
    const summary = get('description') || get('summary') || '';
    if (!title) continue;
    const it = { title, link, source, cat: feed.cat, time: isNaN(t) ? null : new Date(t).toISOString(), summary: summary.slice(0, 280) };
    it.key = title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);   // gộp tin trùng giữa các nguồn
    it.id = hashId(it.key + '|' + (link || dateStr));                        // nhận diện tin mới (FOMC luôn cùng tiêu đề)
    it.score = scoreItem(it, feed);
    it.assets = ASSETS.filter(([, r]) => r.test(title)).map(([a]) => a);
    out.push(it);
  }
  return out;
}

async function collectNews(feeds, opts = {}) {
  const max = opts.maxPerFeed || 25;
  const status = [];
  const results = await Promise.all(feeds.map(async f => {
    try {
      const r = await fetch(f.url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PhucbooNews/1.0)', 'Accept': 'application/rss+xml, application/xml, text/xml' } });
      if (!r.ok) { status.push({ feed: f.name, cat: f.cat, ok: false, status: r.status }); return []; }
      const xml = (await r.text()).slice(0, opts.maxBytes || 250000);
      const items = parseFeed(xml, f, max);
      status.push({ feed: f.name, cat: f.cat, ok: true, n: items.length });
      return items;
    } catch (e) {
      status.push({ feed: f.name, cat: f.cat, ok: false, error: String(e.message || e) });
      return [];
    }
  }));
  const byKey = new Map();
  const ts = it => Date.parse(it.time || 0) || 0;
  for (const it of results.flat()) {
    const prev = byKey.get(it.key);
    if (!prev || ts(it) > ts(prev) || (ts(it) === ts(prev) && it.score > prev.score)) byKey.set(it.key, it);
  }
  const items = [...byKey.values()]
    .filter(it => !it.time || Date.now() - Date.parse(it.time) < 3 * 864e5)
    .sort((a, b) => (Date.parse(b.time || 0) || 0) - (Date.parse(a.time || 0) || 0))
    .slice(0, opts.limit || 150);
  return { fetchedAt: new Date().toISOString(), items, feeds: status };
}

/* =====================================================================
 * CẢNH BÁO TELEGRAM (Cron Trigger mỗi phút)
 * ===================================================================== */
async function tgSend(env, text) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, parse_mode: 'HTML' })
  });
  return r.ok;
}
const escHtml = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function aiCheck(env, it) {
  // Đọc thêm nội dung trang (ví dụ thông cáo FOMC) để biết Fed tăng / giảm / giữ lãi suất
  let body = '';
  try {
    const r = await fetch(it.link, { headers: { 'User-Agent': 'Mozilla/5.0' }, redirect: 'follow', signal: AbortSignal.timeout(6000) });
    if (r.ok) body = decodeXml((await r.text()).slice(0, 120000)).slice(0, 4000);
  } catch { /* bỏ qua */ }
  const prompt = `Tin vừa xuất hiện:\nTiêu đề: ${it.title}\nNguồn: ${it.source}\nTóm tắt RSS: ${it.summary}\nNội dung trang (có thể trống): ${body}\n\nĐây có phải tin có thể làm thị trường crypto / tài chính biến động mạnh NGAY không (quyết định lãi suất, số liệu vĩ mô lệch dự báo, xung đột quân sự lớn, hack / phá sản sàn, quyết định pháp lý lớn)? Tin bình luận, dự đoán, tin cũ thì không. Trả về CHỈ JSON: {"important": true|false, "title_vi": "tiêu đề tiếng Việt ngắn", "summary_vi": "1–2 câu tiếng Việt, nêu con số / quyết định cụ thể nếu có", "impact": "bullish|bearish|neutral", "assets": ["BTC"]}`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: env.ALERT_MODEL || 'claude-haiku-5-5', max_tokens: 400, messages: [{ role: 'user', content: prompt }] })
    });
    if (!r.ok) return null;
    const j = await r.json();
    const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
    const a = text.indexOf('{'), z = text.lastIndexOf('}');
    return a >= 0 ? JSON.parse(text.slice(a, z + 1)) : null;
  } catch { return null; }
}

async function runAlerts(env) {
  if (!env.NEWS_KV || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  const min = parseInt(env.ALERT_MIN_SCORE || '5', 10);
  const { items } = await collectNews(FEEDS.filter(f => f.fast), { maxPerFeed: 15, maxBytes: 80000, limit: 80 });
  const stored = await env.NEWS_KV.get('seen', 'json');
  const firstRun = !stored;
  const seen = new Set(stored || []);
  const fresh = items.filter(it => it.score >= min && !seen.has(it.id) &&
    (!it.time || Date.now() - Date.parse(it.time) < 45 * 60000));
  if (!fresh.length && !firstRun) return;           // không có gì mới: không ghi KV
  items.filter(it => it.score >= min).forEach(it => seen.add(it.id));
  if (!firstRun) {                                   // lần chạy đầu chỉ ghi nhớ, không báo tin cũ
    for (const it of fresh.slice(0, 4)) {
      let ai = null;
      if (env.ANTHROPIC_API_KEY) {
        ai = await aiCheck(env, it);
        if (ai && ai.important === false) continue;
      }
      const icon = ai ? (ai.impact === 'bullish' ? '🟢' : ai.impact === 'bearish' ? '🔴' : '🟡') : '🔥';
      const timeVN = it.time ? new Date(it.time).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';
      const assets = (ai && ai.assets && ai.assets.length ? ai.assets : it.assets).join(', ');
      const msg = `${icon} <b>${escHtml(ai ? ai.title_vi : it.title)}</b>\n` +
        (ai && ai.summary_vi ? `${escHtml(ai.summary_vi)}\n` : '') +
        (ai ? `<i>${escHtml(it.title)}</i>\n` : '') +
        `\n📰 ${escHtml(it.source)}${timeVN ? ' · ' + timeVN : ''}${assets ? ' · ' + escHtml(assets) : ''}\n${escHtml(it.link)}`;
      await tgSend(env, msg);
    }
  }
  await env.NEWS_KV.put('seen', JSON.stringify([...seen].slice(-400)));
}

/* =====================================================================
 * CHAT MIỄN PHÍ: Cloudflare Workers AI (10.000 neurons / ngày miễn phí)
 * ===================================================================== */
async function freeChat(request, env, cors, origin, allowed, anyOrigin) {
  const out = (d, st = 200) => new Response(JSON.stringify(d), { status: st, headers: { ...cors, 'Content-Type': 'application/json' } });
  if (request.method !== 'POST') return out({ ok: false, code: 'METHOD' }, 405);
  if (!anyOrigin && !allowed.includes(origin)) return out({ ok: false, code: 'FORBIDDEN' }, 403);
  if (!env.AI) return out({ ok: false, code: 'NO_AI', error: 'Chưa gắn Workers AI binding tên AI' }, 500);
  let body;
  try { body = await request.json(); } catch { return out({ ok: false, code: 'BAD' }, 400); }
  const msgs = (Array.isArray(body.messages) ? body.messages : []).slice(-20)
    .map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '').slice(0, 8000) }))
    .filter(m => m.content);
  if (!msgs.length) return out({ ok: false, code: 'BAD' }, 400);
  const system = String(body.system || '').slice(0, 10000);
  const model = env.FREE_MODEL || '@cf/google/gemma-4-26b-a4b-it';
  try {
    const stream = await env.AI.run(model, {
      messages: [...(system ? [{ role: 'system', content: system }] : []), ...msgs],
      max_tokens: Math.min(parseInt(body.max_tokens, 10) || 1500, 3000),
      stream: true
    });
    return new Response(stream, { headers: { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
  } catch (e) {
    const msg = String(e.message || e);
    return out({ ok: false, code: /3036|4006|daily|neuron|quota|limit/i.test(msg) ? 'QUOTA' : 'AI_FAIL', error: msg }, 502);
  }
}

/* =====================================================================
 * YOUTUBE qua cobalt (instance riêng của bạn) + oEmbed để lấy tiêu đề
 * ===================================================================== */
async function cobaltCall(env, body) {
  const headers = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
  if (env.COBALT_API_KEY) headers['Authorization'] = 'Api-Key ' + env.COBALT_API_KEY;
  const res = await fetch(env.COBALT_API_URL.replace(/\/+$/, '') + '/', { method: 'POST', headers, body: JSON.stringify(body) });
  let j; try { j = await res.json(); } catch { throw fail('YT_FAIL', 'cobalt trả về không phải JSON (HTTP ' + res.status + ')'); }
  if (j.status === 'error') throw fail('YT_FAIL', (j.error && j.error.code) || 'cobalt error');
  if (j.status === 'tunnel' || j.status === 'redirect') return { url: j.url, filename: j.filename };
  if (j.status === 'picker' && j.picker && j.picker[0]) return { url: j.picker[0].url, filename: '' };
  throw fail('YT_FAIL', 'cobalt status: ' + j.status);
}

async function youtube(link, env, quality) {
  if (!env.COBALT_API_URL) throw fail('YT_NO_BACKEND');
  const q = ['360', '480', '720', '1080', '1440', '2160', 'max'].includes(quality) ? quality : '1080';
  const [meta, video, audio] = await Promise.all([
    fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(link)).then(r => r.ok ? r.json() : {}).catch(() => ({})),
    cobaltCall(env, { url: link, videoQuality: q, downloadMode: 'auto', youtubeVideoCodec: 'h264', filenameStyle: 'basic' }).catch(e => e),
    cobaltCall(env, { url: link, downloadMode: 'audio', audioFormat: 'mp3', audioBitrate: '128', filenameStyle: 'basic' }).catch(e => e)
  ]);
  const items = [];
  if (!(video instanceof Error)) items.push({ kind: 'video_hd', label: q === 'max' ? 'max' : q + 'p', url: video.url, ext: 'mp4', direct: true, filename: video.filename });
  if (!(audio instanceof Error)) items.push({ kind: 'audio', url: audio.url, ext: 'mp3', direct: true, filename: audio.filename });
  if (!items.length) throw (video instanceof Error ? video : audio);
  const id = (link.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/) || [])[1] || '';
  return {
    platform: 'youtube',
    id,
    title: meta.title || '',
    author: meta.author_name || '',
    cover: meta.thumbnail_url || (id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null),
    duration: null,
    items
  };
}
