import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces, hostname } from 'node:os';
import { join } from 'node:path';
import { Queue, createStore, fail } from './store.mjs';
import { createSearch } from './search.mjs';
import { discoverModels } from './codex.mjs';

const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};
const staticFiles = {
  '/': 'index.html',
  '/gallery.js': 'gallery.js',
  '/materials.js': 'materials.js',
  '/materials.css': 'materials.css',
  '/tasks.js': 'tasks.js',
  '/tasks.css': 'tasks.css',
  '/author.svg': 'author.svg',
};
const mime = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  gif: 'image/gif',
  webp: 'image/webp',
};
function send(res, code, data) {
  res.writeHead(code, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
async function body(req) {
  let size = 0;
  const bytes = [];
  for await (const b of req) {
    size += b.length;
    if (size > 4096) throw fail(413, '请求过长');
    bytes.push(b);
  }
  try {
    return JSON.parse(Buffer.concat(bytes).toString('utf8'));
  } catch {
    throw fail(400, '请提交有效的 JSON');
  }
}
export const lan = () =>
  Object.values(networkInterfaces())
    .flat()
    .filter((n) => n.family === 'IPv4' && !n.internal && privateIP(n.address))
    .map((n) => n.address);
const privateIP = (ip) =>
  /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip?.replace(/^::ffff:/, ''));
export function createApp({ dir, run = createSearch(dir), seed = true, loadModels = discoverModels }) {
  // Share one App Server lookup across clients and validate submissions against the same list.
  let catalog,
    expires = 0;
  function getModels() {
    if (!catalog || Date.now() >= expires) {
      expires = Date.now() + 5 * 60_000;
      catalog = loadModels()
        .then((models) => {
          if (!models.length) throw Error('没有可选模型');
          return models;
        })
        .catch(() => {
          catalog = null;
          throw fail(503, '无法读取 Codex 模型，请稍后重试');
        });
    }
    return catalog;
  }
  const db = createStore(dir, seed),
    streams = new Set();
  const queue = new Queue(db, run, () => {
    const event = 'data: ' + JSON.stringify(queue.snapshot()) + '\n\n';
    for (const s of streams) {
      if (s.writableLength > 1e6) s.destroy();
      else s.write(event);
    }
  });
  const timer = setInterval(() => {
    for (const s of streams) s.write(': ping\n\n');
  }, 18000);
  timer.unref();
  const local = new Set(['localhost', '127.0.0.1', hostname().toLowerCase(), ...lan()]);
  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host?.toLowerCase();
      const sock = req.socket;
      if (
        !privateIP(sock.remoteAddress) ||
        !host ||
        (!local.has(host.split(':')[0]) && sock.localAddress !== host.split(':')[0])
      )
        throw fail(403, '仅供本机和局域网访问');
      const url = new URL(req.url, 'http://localhost'),
        path = url.pathname;
      if (req.headers.origin && req.headers.origin !== 'http://' + host)
        throw fail(403, '不允许跨站操作');
      if (req.method === 'GET') {
        if (path === '/api/state') return send(res, 200, queue.snapshot());
        if (path === '/api/models') return send(res, 200, { models: await getModels() });
        if (path === '/api/notes') return send(res, 200, { version: queue.version, notes: db.notes() });
        if (path === '/api/events') {
          res.writeHead(200, {
            ...headers,
            'Content-Type': 'text/event-stream; charset=utf-8',
            'X-Accel-Buffering': 'no',
            Connection: 'keep-alive',
          });
          res.write('retry: 2500\ndata: ' + JSON.stringify(queue.snapshot()) + '\n\n');
          streams.add(res);
          res.on('close', () => streams.delete(res));
          return;
        }
        const asset = /^\/media\/([a-f0-9]{64}\.(?:webp|gif))$/.exec(path);
        let data;
        if (asset) {
          data = await readFile(join(dir, 'media', asset[1])).catch((e) => {
            if (e.code !== 'ENOENT') throw e;
            return readFile(new URL('../seed/media/' + asset[1], import.meta.url));
          });
        } else if (Object.hasOwn(staticFiles, path))
          data = await readFile(new URL('../public/' + staticFiles[path], import.meta.url));
        else throw fail(404, '未找到页面');
        const ext = path === '/' ? 'html' : path.split('.').at(-1);
        res.writeHead(200, {
          ...headers,
          'Content-Type': mime[ext],
          'Content-Length': data.length,
          'Cache-Control': asset ? 'private, max-age=31536000, immutable' : 'no-cache',
        });
        return res.end(data);
      }
      if (
        req.headers['content-type']?.split(';')[0] !== 'application/json' ||
        req.headers['sec-fetch-site'] === 'cross-site'
      )
        throw fail(415, '仅接受同源 JSON 请求');
      if (req.method === 'POST' && path === '/api/jobs') {
        const input = await body(req);
        const models =
          input?.model !== undefined || input?.effort !== undefined ? await getModels() : undefined;
        return send(res, 202, queue.submit(input, models));
      }
      const note = /^\/api\/notes\/([^/]+)$/.exec(path);
      if (note && ['PATCH', 'DELETE'].includes(req.method)) {
        let key;
        try {
          key = decodeURIComponent(note[1]);
        } catch {
          throw fail(400, '无效的素材编号');
        }
        if (req.method === 'PATCH') return send(res, 200, queue.editTags(key, await body(req)));
        queue.removeNote(key);
        return send(res, 200, { deleted: true });
      }
      const m = /^\/api\/jobs\/([a-f0-9-]+)(?:\/(retry|cancel|interrupt))?$/.exec(path);
      if (m && ((m[2] && req.method === 'POST') || (!m[2] && req.method === 'DELETE'))) {
        const j = queue.action(m[1], m[2] || 'delete');
        return send(res, 200, j ?? { deleted: true });
      }
      throw fail(404, '未找到操作');
    } catch (e) {
      if (e.status) send(res, e.status, { error: e.message });
      else if (e.code === 'ENOENT') send(res, 404, { error: '文件不存在' });
      else {
        console.error(e);
        send(res, 500, { error: '服务异常，请查看日志' });
      }
    }
  });
  server.once('listening', () => queue.start());
  function close() {
    clearInterval(timer);
    queue.shutdown();
    for (const res of streams) res.end();
    return new Promise((resolve) =>
      server.close(() => {
        db.close();
        resolve();
      }),
    );
  }
  return { queue, server, close };
}
