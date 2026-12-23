import { readFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PROMPT, TOOLS } from '../src/studio/agent/spec';

/**
 * Passes one turn of the Studio's assistant on to a model, adding what the page must not hold or
 * decide: the key, the model, the instructions and the actions. It keeps nothing between requests.
 */
const PORT = Number(process.env.AGENT_PORT ?? 5210);
const SETTINGS = join(homedir(), '.config/buildable/agent.env');
const MOST_BYTES = 400_000;
const TIMEOUT_MS = 120_000;
const HOUR_MS = 3_600_000;
// One request takes a few turns. Only visitors who come through the public site are counted.
const VISITOR_HOURLY = 150;
const EVERYONE_DAILY = 800;
const ROLES = new Set(['user', 'assistant', 'tool']);

/** Read for every request, so a new key or model works without a restart. */
function settings(): Record<string, string> {
  try {
    return Object.fromEntries(readFileSync(SETTINGS, 'utf8').split('\n').flatMap((line) => {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
      return m ? [[m[1], m[2].replace(/^(["'])(.*)\1$/, '$2')]] : [];
    }));
  } catch {
    return {};
  }
}

class Problem extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Turns taken since a visitor's hour, or everyone's day, began. */
const taken = new Map<string, { since: number; turns: number }>();
function spend(who: string, most: number, spanMs: number): boolean {
  const now = Date.now();
  let t = taken.get(who);
  if (!t || now - t.since > spanMs) taken.set(who, (t = { since: now, turns: 0 }));
  return ++t.turns <= most;
}
function allow(req: IncomingMessage) {
  // The web server sets this to the real address, whatever the visitor sent.
  const visitor = String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim();
  if (!visitor) return;
  if (taken.size > 5000) for (const [who, t] of taken) if (who !== 'everyone' && Date.now() - t.since > HOUR_MS) taken.delete(who);
  if (!spend(visitor, VISITOR_HOURLY, HOUR_MS)) throw new Problem(429, 'You have used the assistant a lot. Try again in an hour.');
  if (!spend('everyone', EVERYONE_DAILY, 24 * HOUR_MS)) throw new Problem(429, 'The assistant is at its limit for today. Try again tomorrow.');
}

async function body(req: IncomingMessage): Promise<{ messages: { role: string }[]; session: string }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MOST_BYTES) throw new Problem(413, 'This conversation is too long. Start a new one.');
    chunks.push(c);
  }
  let sent;
  try {
    sent = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new Problem(400, 'Not valid JSON.');
  }
  const { messages, session } = sent ?? {};
  if (!Array.isArray(messages) || !messages.length || !messages.every((m) => ROLES.has(m?.role)) || typeof session !== 'string' || !/^[\w-]{8,64}$/.test(session)) throw new Problem(400, 'Not a conversation.');
  return { messages, session };
}

async function turn(req: IncomingMessage, gone: AbortSignal) {
  const { messages, session } = await body(req);
  const { AGENT_API_KEY: key, AGENT_BASE_URL: base, AGENT_MODEL: model } = settings();
  if (!key || !base || !model) throw new Problem(503, 'The assistant is not set up yet: it needs a key, an address and a model.');
  let answer: Response;
  try {
    answer = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'user-agent': 'buildable-studio/0.1', 'x-opencode-session': session },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: PROMPT }, ...messages], tools: TOOLS }),
      signal: AbortSignal.any([gone, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch (e) {
    throw new Problem(504, (e as Error).name === 'TimeoutError' ? 'The model took too long to answer.' : 'The model could not be reached.');
  }
  const text = await answer.text();
  if (!answer.ok) {
    console.error(answer.status, text.slice(0, 500));
    throw new Problem(502, answer.status === 429 ? 'The model is at its usage limit. Try again later.' : answer.status === 401 || answer.status === 403 ? 'The model refused the key.' : 'The model returned an error.');
  }
  let message;
  try {
    message = JSON.parse(text).choices[0].message;
  } catch {
    message = null;
  }
  if (!message) throw new Problem(502, 'The model returned an answer that could not be read.');
  return { message };
}

createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const send = (status: number, data: unknown) => {
    if (!res.writableEnded && !res.destroyed) res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(data));
  };
  // How the Studio finds out whether there is an assistant here.
  if (req.method === 'GET' && req.url === '/api/agent') return send(200, { ready: true });
  if (req.method !== 'POST' || req.url !== '/api/agent') return send(404, { error: 'Nothing here.' });
  // Only a page of this site can send JSON here without the browser asking first.
  if (!req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'Send JSON.' });
  const gone = new AbortController();
  res.on('close', () => gone.abort());
  try {
    allow(req);
    send(200, await turn(req, gone.signal));
  } catch (e) {
    if (e instanceof Problem) return send(e.status, { error: e.message });
    console.error(e);
    send(500, { error: 'Something went wrong.' });
  }
}).listen(PORT, '127.0.0.1', () => console.log(`assistant on 127.0.0.1:${PORT}`));
