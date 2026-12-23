import type { Solid } from '../model';
import { type Outcome, act } from './actions';
import { type Scene, describe } from './scene';

interface Call {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
/** Kept exactly as the model sent it: some need parts of it back that mean nothing here. */
export interface Message {
  role: 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: Call[];
  tool_call_id?: string;
}

export interface Run {
  /** The conversation so far; the run adds to it. */
  messages: Message[];
  request: string;
  scene: Scene;
  /** Asks the model for its next message. */
  ask(messages: Message[]): Promise<Message>;
  /** Shows an action's outcome before the next one starts. */
  show(out: Outcome & { ok: boolean }): Promise<void>;
  /** Something the model said on the way or at the end. */
  say(text: string): void;
  signal: AbortSignal;
}

const MOST_TURNS = 30;
const SCENE = /^<scene>[\s\S]*?<\/scene>\n/;

/** Lets the model act on the scene until it has nothing left to do. Returns the parts it worked on. */
export async function runAgent({ messages, request, scene, ask, show, say, signal }: Run): Promise<number[]> {
  // Only the newest request carries the scene: an old one would be wrong by now.
  for (const m of messages) if (m.role === 'user' && m.content) m.content = m.content.replace(SCENE, '');
  messages.push({ role: 'user', content: `<scene>\n${describe(scene)}\n</scene>\n${request}` });
  let solids: Solid[] = scene.solids;
  let last: number[] = [];
  const worked = new Set<number>();
  for (let turn = 0; turn < MOST_TURNS; turn++) {
    const message = await ask(messages);
    signal.throwIfAborted();
    messages.push(message);
    if (message.content?.trim()) say(message.content.trim());
    if (!message.tool_calls?.length) {
      if (!message.content?.trim()) say('Done.');
      return [...worked].filter((id) => solids.some((s) => s.id === id));
    }
    for (const [i, call] of message.tool_calls.entries()) {
      const out = act(call.function.name, call.function.arguments, { ...scene, solids }, last);
      solids = out.solids;
      last = out.touched;
      if (call.function.name !== 'look') for (const id of out.ok ? out.touched : []) worked.add(id);
      messages.push({ role: 'tool', tool_call_id: call.id, content: out.text });
      await show(out);
      if (!signal.aborted) continue;
      // Every call needs an answer, or the conversation cannot go on after a stop.
      for (const rest of message.tool_calls.slice(i + 1)) messages.push({ role: 'tool', tool_call_id: rest.id, content: 'Not done: the user stopped it.' });
      signal.throwIfAborted();
    }
  }
  say(`Stopped after ${MOST_TURNS} rounds. Tell me to go on if it isn't finished.`);
  return [...worked].filter((id) => solids.some((s) => s.id === id));
}

/** Whether this site has an assistant: a copy of it that is only files has none. */
export const hasServer = (url = '/api/agent'): Promise<boolean> =>
  fetch(url).then(async (r) => r.ok && (await r.json()).ready === true).catch(() => false);

/** The next message, from this site's server. */
export async function askServer(messages: Message[], session: string, signal: AbortSignal, url = '/api/agent'): Promise<Message> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages, session }), signal });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error('The assistant could not be reached.');
  }
  const answer = await res.json().catch(() => null);
  if (!res.ok || !answer?.message) throw new Error(answer?.error ?? 'The assistant is not running.');
  return answer.message;
}
