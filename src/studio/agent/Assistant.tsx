import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ArrowUp, RotateCcw, Sparkles, Square, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { Outcome } from './actions';
import { type Message, askServer, runAgent } from './loop';
import type { Scene } from './scene';

interface Props {
  ref: Ref<AssistantHandle>;
  open: boolean;
  onOpen(open: boolean): void;
  busy: boolean;
  /** How many parts are picked: "this" in a request means them. */
  picked: number;
  hasPlot: boolean;
  /** The scene to work on; nothing else changes it until `onEnd`. */
  onStart(): Scene;
  onShow(out: Outcome, signal: AbortSignal): Promise<void>;
  /** The run is over, finished or not, having worked on these parts. */
  onEnd(worked: number[]): void;
}
export interface AssistantHandle {
  stop(): void;
}

type Entry = { who: 'user' | 'step' | 'assistant' | 'problem'; text: string };

const IDEAS = ['A 13-floor twisted tower, 20 × 20 m, with rounded corners', 'A round 30-floor tower that gets thinner, on a 4-floor podium'];
const PLOT_IDEA = 'An 8-floor U-shape on my plot, open to the road';
const CHANGE_IDEAS = ['Make this 2 floors taller', 'Put a second one beside it, half as tall'];

/** The conversation with the assistant that builds. */
export function Assistant({ ref, open, onOpen, busy, picked, hasPlot, onStart, onShow, onEnd }: Props) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [text, setText] = useState('');
  const talk = useRef<{ messages: Message[]; session: string } | null>(null);
  const running = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const stop = () => running.current?.abort();
  useImperativeHandle(ref, () => ({ stop }), []);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [entries, busy, open]);

  const add = (who: Entry['who'], text: string) => setEntries((all) => [...all, { who, text }]);
  const send = async (request: string) => {
    if (!request.trim() || running.current) return;
    const { signal } = (running.current = new AbortController());
    const { messages, session } = (talk.current ??= { messages: [], session: newSession() });
    setText('');
    add('user', request.trim());
    const worked = new Set<number>();
    try {
      const parts = await runAgent({
        messages,
        request: request.trim(),
        scene: onStart(),
        ask: (m) => askServer(m, session, signal),
        async show(out) {
          if (!out.ok) return; // the model sees why and tries again
          for (const id of out.touched) worked.add(id);
          add('step', out.say);
          await onShow(out, signal);
        },
        say: (t) => add('assistant', t),
        signal,
      });
      onEnd(parts);
    } catch (e) {
      onEnd([...worked]);
      const kept = worked.size ? ' What was built so far is still here; Undo takes it back.' : '';
      add(signal.aborted ? 'assistant' : 'problem', `${signal.aborted ? 'Stopped.' : e instanceof Error ? e.message : 'Something went wrong.'}${kept}`);
    } finally {
      running.current = null;
      input.current?.focus();
    }
  };

  if (!open) {
    return (
      <Button variant="ghost" size="icon-lg" aria-label="Assistant" title="Build with words (/)" onClick={() => onOpen(true)} className="absolute bottom-5 left-4 z-20 size-11 rounded-2xl bg-card text-emerald-700 shadow-xl ring-1 shadow-slate-900/10 ring-foreground/5 hover:bg-card hover:text-emerald-800 max-sm:bottom-24">
        <Sparkles />
      </Button>
    );
  }
  const ideas = picked ? CHANGE_IDEAS : hasPlot ? [PLOT_IDEA, ...IDEAS] : IDEAS;
  return (
    <section aria-label="Assistant" className="absolute bottom-5 left-4 z-20 flex max-h-[min(34rem,calc(100dvh-7rem))] w-80 max-w-[calc(100vw-2rem)] flex-col rounded-2xl bg-card text-sm shadow-xl ring-1 shadow-slate-900/10 ring-foreground/5 max-lg:bottom-24">
      <header className="flex items-center gap-1 py-2 pr-2 pl-4">
        <h2 className="mr-auto font-semibold">Assistant</h2>
        {entries.length > 0 && (
          <Button variant="ghost" size="icon-sm" aria-label="New conversation" title="New conversation" disabled={busy} onClick={() => {
            talk.current = null;
            setEntries([]);
            input.current?.focus();
          }}>
            <RotateCcw />
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="Close" title="Close" onClick={() => onOpen(false)}>
          <X />
        </Button>
      </header>
      <div role="log" aria-live="polite" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pb-2 select-text">
        {!entries.length && ideas.map((idea) => (
          <button key={idea} type="button" onClick={() => void send(idea)} className="rounded-xl bg-muted px-3 py-2 text-left text-xs text-slate-600 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            {idea}
          </button>
        ))}
        {entries.map(({ who, text }, i) => (
          <p
            key={i}
            className={cn(
              'whitespace-pre-wrap',
              who === 'user' && 'mt-2 max-w-[90%] self-end rounded-2xl rounded-br-md bg-emerald-50 px-3 py-2 text-emerald-950 first:mt-0',
              who === 'step' && 'border-l-2 border-emerald-600/30 pl-2.5 text-xs text-muted-foreground',
              who === 'problem' && 'text-destructive',
            )}
          >
            {text}
          </p>
        ))}
        {busy && entries.at(-1)?.who !== 'assistant' && <p className="animate-pulse text-xs text-muted-foreground">Working…</p>}
        <div ref={end} />
      </div>
      <form
        className="m-2 mt-1 flex items-end gap-1 rounded-xl bg-muted p-1 focus-within:ring-2 focus-within:ring-ring/50"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <textarea
          ref={input}
          aria-label="What to build or change"
          rows={1}
          maxLength={2000}
          value={text}
          placeholder={picked ? `Change ${picked === 1 ? 'the selected part' : `the ${picked} selected parts`}` : 'Describe a building'}
          onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            void send(text);
          }}
          className="field-sizing-content max-h-32 min-h-8 flex-1 resize-none bg-transparent px-2 py-1.5 outline-none placeholder:text-muted-foreground"
        />
        {busy ? (
          <Button type="button" size="icon" aria-label="Stop" title="Stop (Esc)" onClick={stop} className="rounded-lg">
            <Square className="fill-current" />
          </Button>
        ) : (
          <Button type="submit" size="icon" aria-label="Send" title="Send (Enter)" disabled={!text.trim()} className="rounded-lg bg-emerald-700 text-white hover:bg-emerald-800">
            <ArrowUp />
          </Button>
        )}
      </form>
    </section>
  );
}

// randomUUID is only there on https and localhost.
const newSession = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
