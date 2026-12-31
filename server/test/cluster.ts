// Imitates Vercel: two instances with separate disks, a balancer that picks one at random, and
// Redis behind the Upstash REST format. Needs redis-server and a finished Vercel build.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ROOT_DIR, type Provider } from '../src/config.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.webp': 'image/webp',
};
const listen = (server: Server): Promise<number> =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });

type Reply = string | number | null | Reply[];

/** Reads one Redis reply. Returns null when more bytes are needed. */
function parse(data: Buffer, at = 0): { value: Reply; next: number } | null {
  const line = data.indexOf('\r\n', at);
  if (line < 0) return null;
  const head = data.toString('utf8', at + 1, line);
  const next = line + 2;
  const type = String.fromCharCode(data[at] ?? 0);
  if (type === '+') return { value: head, next };
  if (type === '-') throw new Error(head);
  if (type === ':') return { value: Number(head), next };
  const size = Number(head);
  if (size < 0) return { value: null, next };
  if (type === '$') {
    if (data.length < next + size + 2) return null;
    return { value: data.toString('utf8', next, next + size), next: next + size + 2 };
  }
  const items: Reply[] = [];
  let position = next;
  for (let i = 0; i < size; i++) {
    const item = parse(data, position);
    if (!item) return null;
    items.push(item.value);
    position = item.next;
  }
  return { value: items, next: position };
}

function redisCommand(port: number, command: (string | number)[]): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = Buffer.alloc(0);
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      try {
        const reply = parse(data);
        if (!reply) return;
        resolve(reply.value);
      } catch (error) {
        reject(error);
      }
      socket.end();
    });
    const parts = command.map((part) => `$${Buffer.byteLength(String(part))}\r\n${part}\r\n`);
    socket.write(`*${command.length}\r\n${parts.join('')}`);
  });
}

export async function startCluster(ai: Provider): Promise<{ url: string; close(): Promise<void> }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'last-call-cluster-'));
  const children: ChildProcess[] = [];
  const redisPort = 20_000 + Math.floor(Math.random() * 20_000);
  children.push(spawn('redis-server', ['--port', String(redisPort), '--save', '', '--dir', dir]));

  const rest = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as (string | number)[][];
    try {
      if (req.url === '/multi-exec') {
        for (const command of body) await redisCommand(redisPort, command);
        res.end('[]');
      } else {
        const result = await redisCommand(redisPort, body as unknown as (string | number)[]);
        res.end(JSON.stringify({ result }));
      }
    } catch (error) {
      res.writeHead(400).end(String(error));
    }
  });
  const restPort = await listen(rest);

  const output = path.join(ROOT_DIR, '.vercel', 'output');
  const start = `import h from ${JSON.stringify(path.join(output, 'functions/api.func/index.mjs'))};
    import { createServer } from 'node:http';
    const s = createServer(h).listen(0, '127.0.0.1', () => console.log('PORT=' + s.address().port));`;
  const ports = await Promise.all(
    ['a', 'b'].map((name) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', start], {
        env: {
          PATH: process.env.PATH,
          DATA_DIR: path.join(dir, name),
          KV_REST_API_URL: `http://127.0.0.1:${restPort}`,
          KV_REST_API_TOKEN: 'test',
          LLM_BASE_URL: ai.baseUrl,
          LLM_API_KEY: ai.apiKey,
          SPEECH_BASE_URL: ai.baseUrl,
          SPEECH_API_KEY: ai.apiKey,
          SPEECH_MIN_INTERVAL_MS: '0',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      children.push(child);
      return new Promise<number>((resolve) => {
        child.stdout?.on('data', (text) => {
          const port = /PORT=(\d+)/.exec(String(text))?.[1];
          if (port) resolve(Number(port));
        });
      });
    }),
  );

  const balancer = createServer((req, res) => {
    const url = req.url ?? '/';
    if (!url.startsWith('/api/')) {
      const file = path.join(output, 'static', url === '/' ? 'index.html' : url.split('?')[0] ?? '');
      res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
      res.end(readFileSync(file));
      return;
    }
    const port = ports[Math.floor(Math.random() * ports.length)];
    const { method, headers } = req;
    const forward = request({ port, host: '127.0.0.1', path: url, method, headers }, (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    });
    forward.on('error', () => res.destroy());
    req.pipe(forward);
  });
  const port = await listen(balancer);
  await sleep(300);
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      for (const server of [balancer, rest]) {
        server.closeAllConnections();
        server.close();
      }
      for (const child of children) child.kill();
      await sleep(200);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
