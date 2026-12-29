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

export function createServer() {
  return httpCreateServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true });

      if (url.pathname === '/api/config' && req.method === 'GET') {
        const cfg = await loadConfig();
        return sendJson(res, 200, {
          base_url: cfg.base_url || '',
          model: cfg.model || '',
          has_key: !!cfg.api_key,
        });
      }

      if (url.pathname === '/api/config' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req) || '{}');
        const cfg = await loadConfig();
        if (body.base_url !== undefined) cfg.base_url = String(body.base_url).trim();
        if (body.model !== undefined) cfg.model = String(body.model).trim();
        if (body.api_key) cfg.api_key = String(body.api_key).trim();
        await writeFile(CONFIG_PATH, JSON.stringify(cfg, null, 2));
        return sendJson(res, 200, { ok: true, has_key: !!cfg.api_key });
      }

      if (url.pathname === '/api/chat' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req) || '{}');
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const cfg = await loadConfig();
        if (body.mock || !cfg.api_key || !cfg.base_url || !cfg.model) {
          return sendJson(res, 200, { content: mockReply(messages), mock: true });
        }
        const base = cfg.base_url.replace(/\/+$/, '');
        const upstream = await fetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${cfg.api_key}`,
          },
          body: JSON.stringify({
            model: cfg.model,
            messages,
            temperature: body.temperature ?? 1,
            max_tokens: body.max_tokens ?? 1024,
          }),
        });
        const data = await upstream.json().catch(() => ({}));
        if (!upstream.ok) {
          return sendJson(res, 502, { error: `upstream ${upstream.status}`, detail: data?.error?.message || '' });
        }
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
