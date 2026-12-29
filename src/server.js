// Yaoyao Tavern backend: static files + OpenAI-compatible chat proxy.
// Zero dependencies. The API key lives only in local config.json (gitignored).
import { createServer as httpCreateServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CONFIG_PATH = join(ROOT, 'config.json');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export async function loadConfig() {
  if (!existsSync(CONFIG_PATH)) return {};
  try { return JSON.parse(await readFile(CONFIG_PATH, 'utf8')); } catch { return {}; }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

function mockReply(messages) {
  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  const text = lastUser ? lastUser.content : '';
  return `（mock 模式）收到啦，你说的是「${text.slice(0, 60)}」。在设置里填好 base_url、api_key 和 model，我就能真调模型陪你聊`;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Accept base_url with or without the /v1 suffix (GG公益站首帖填的是无 /v1 版).
export function normalizeBase(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) return '';
  return base.endsWith('/v1') ? base : `${base}/v1`;
}

function sseHeaders(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
}

function sseDelta(res, content) {
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
}

async function streamMock(res, messages, delayMs = 15) {
  sseHeaders(res);
  const chars = [...mockReply(messages)];
  for (let i = 0; i < chars.length; i += 4) {
    sseDelta(res, chars.slice(i, i + 4).join(''));
    if (delayMs > 0) await sleep(delayMs);
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

// options.config lets tests inject config without touching local config.json.
export function createServer(options = {}) {
  const getConfig = async () => options.config ?? loadConfig();
  return httpCreateServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true });

      if (url.pathname === '/api/config' && req.method === 'GET') {
        const cfg = await getConfig();
        return sendJson(res, 200, {
          base_url: cfg.base_url || '',
          model: cfg.model || '',
          has_key: !!cfg.api_key,
        });
      }

      if (url.pathname === '/api/config' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req) || '{}');
        const cfg = await getConfig();
        if (body.base_url !== undefined) cfg.base_url = String(body.base_url).trim();
        if (body.model !== undefined) cfg.model = String(body.model).trim();
        if (body.api_key) cfg.api_key = String(body.api_key).trim();
        await writeFile(CONFIG_PATH, JSON.stringify(cfg, null, 2));
        return sendJson(res, 200, { ok: true, has_key: !!cfg.api_key });
      }

      if (url.pathname === '/api/models' && req.method === 'GET') {
        const cfg = await getConfig();
        if (!cfg.api_key || !cfg.base_url) {
          return sendJson(res, 200, { models: [], mock: true, current: cfg.model || '' });
        }
        const upstream = await fetch(`${normalizeBase(cfg.base_url)}/models`, {
          headers: { authorization: `Bearer ${cfg.api_key}` },
        });
        if (!upstream.ok) {
          const data = await upstream.json().catch(() => ({}));
          return sendJson(res, 502, { error: `upstream ${upstream.status}`, detail: data?.error?.message || '' });
        }
        const data = await upstream.json().catch(() => ({}));
        const models = (Array.isArray(data?.data) ? data.data : [])
          .map(m => (typeof m === 'string' ? m : m?.id)).filter(Boolean);
        return sendJson(res, 200, { models, mock: false, current: cfg.model || '' });
      }

      if (url.pathname === '/api/chat' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req) || '{}');
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const cfg = await getConfig();
        const wantStream = body.stream === true;
        // Per-request model override: switching models in the UI takes
        // effect on the very next message, no config save round-trip needed.
        const model = String(body.model || '').trim() || cfg.model;
        if (body.mock || !cfg.api_key || !cfg.base_url || !model) {
          if (wantStream) return streamMock(res, messages, body.mockDelayMs ?? 15);
          return sendJson(res, 200, { content: mockReply(messages), mock: true });
        }
        const upstream = await fetch(`${normalizeBase(cfg.base_url)}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${cfg.api_key}`,
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: body.temperature ?? 1,
            max_tokens: body.max_tokens ?? 1024,
            ...(wantStream ? { stream: true } : {}),
          }),
        });
        if (!upstream.ok) {
          const data = await upstream.json().catch(() => ({}));
          return sendJson(res, 502, { error: `upstream ${upstream.status}`, detail: data?.error?.message || '' });
        }
        if (wantStream && upstream.body) {
          // SSE passthrough: forward upstream chunks untouched.
          sseHeaders(res);
          try {
            for await (const chunk of upstream.body) res.write(chunk);
          } catch { /* upstream cut off; close what we have */ }
          return res.end();
        }
        const data = await upstream.json().catch(() => ({}));
        const content = data?.choices?.[0]?.message?.content || '';
        return sendJson(res, 200, { content, mock: false, usage: data.usage || null });
      }

      // Static: / -> public/index.html, /examples/* -> examples/*
      let rel = url.pathname === '/' ? 'public/index.html' : url.pathname.slice(1);
      if (!rel.startsWith('public/') && !rel.startsWith('examples/')) rel = 'public/' + rel;
      const filePath = normalize(join(ROOT, rel));
      if (!filePath.startsWith(ROOT) || !existsSync(filePath)) {
        res.writeHead(404); return res.end('not found');
      }
      const data = await readFile(filePath);
      res.writeHead(200, { 'content-type': MIME[extname(filePath)] || 'application/octet-stream' });
      return res.end(data);
    } catch (err) {
      return sendJson(res, 500, { error: String(err?.message || err) });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT || 8765);
  createServer().listen(port, () => {
    console.log(`Yaoyao Tavern: http://localhost:${port}`);
  });
}
