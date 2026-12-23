import { type ReactNode, useEffect, useState } from 'react';
import { ArrowDownToLine, Copy, Layers2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { FLOOR_M, type Solid, floorAreaOf, floorsOf, setSize, sizeOf, tidyTurn } from './model';

interface Props {
  picked: Solid[];
  /** Shows a change while a slider moves; `done` keeps it. */
  onChange(next: Solid, done: boolean): void;
  /** Carries on the row the picked copy started; null when it isn't the newest copy. */
  onRepeat: ((times: number) => void) | null;
  onGroup(on: boolean): void;
  /** How many parts the building has when the picked ones are loose in it; 0 otherwise. */
  looseIn: number;
  onGroupAll(): void;
  onCopy(): void;
  onStack(): void;
  onDrop(): void;
  onDelete(): void;
}

const MOST_COPIES = 150;
const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const fine = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, useGrouping: false });

/** Everything about the picked solid that can be set by number. */
export function Inspector({ picked, onChange, onRepeat, onGroup, looseIn, onGroupAll, onCopy, onStack, onDrop, onDelete }: Props) {
  const [s] = picked;
  if (!s) return null;
  const { w, d } = sizeOf(s.base);
  const area = picked.reduce((sum, p) => sum + floorAreaOf(p), 0);
  return (
    <aside aria-label="Picked shape" className="flex w-60 flex-col gap-4 rounded-2xl bg-card p-4 text-xs shadow-xl shadow-slate-900/10 ring-1 ring-foreground/5">
      {looseIn > 0 && (
        <div className="flex items-center justify-between gap-2">
          <p className="text-muted-foreground">{looseIn} loose parts</p>
          <Button variant="secondary" size="xs" title="Make it one building, picked with one click" onClick={onGroupAll}>
            Group all
          </Button>
        </div>
      )}
      {picked.length === 1 ? (
        <>
          <Section title="Size">
            <div className="grid grid-cols-2 gap-2">
              {s.base.kind === 'circle' ? (
                <Field label="Across" unit="m" value={w} onSet={(v) => onChange(setSize(s, v, v), true)} />
              ) : (
                <>
                  <Field label="Width" unit="m" value={w} onSet={(v) => onChange(setSize(s, v, d), true)} />
                  <Field label="Depth" unit="m" value={d} onSet={(v) => onChange(setSize(s, w, v), true)} />
                </>
              )}
              <Field label="Height" unit="m" value={s.height} onSet={(v) => onChange({ ...s, height: Math.max(0.5, v) }, true)} />
              <Field label="Floors" value={floorsOf(s)} onSet={(v) => onChange({ ...s, height: Math.max(1, Math.round(v)) * FLOOR_M }, true)} />
            </div>
          </Section>
          {s.base.kind === 'poly' && <Section title="Corners">
            <Range label="Rounding" unit=" m" value={s.corner} min={0} max={Math.max(5, Math.round(Math.min(w, d) / 2))} step={0.5} rest={0} onSlide={(corner, done) => onChange({ ...s, corner }, done)} />
          </Section>}
          <Section title="Position">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Turn" unit="°" signed value={s.turn} onSet={(v) => onChange({ ...s, turn: tidyTurn(v) }, true)} />
              <Field label="Lifted" unit="m" signed value={s.z} onSet={(v) => onChange({ ...s, z: v }, true)} />
            </div>
          </Section>
        </>
      ) : (
        <div className="flex items-center justify-between">
          <p className="font-medium">{picked.length} parts</p>
          {s.group !== undefined && picked.every((p) => p.group === s.group) ? (
            <Button variant="secondary" size="xs" title="Ungroup (Ctrl+Shift+G)" onClick={() => onGroup(false)}>
              Ungroup
            </Button>
          ) : (
            <Button variant="secondary" size="xs" title="Group (Ctrl+G)" onClick={() => onGroup(true)}>
              Group
            </Button>
          )}
        </div>
      )}
      {onRepeat && <Repeat onRepeat={onRepeat} />}
      <p className="flex justify-between text-muted-foreground tabular-nums">
        Floor area <span className="text-foreground">{whole.format(area)} m²</span>
      </p>
      <div className="flex justify-between border-t border-border/70 pt-3">
        <Action label="Copy beside" keys="Ctrl+D" icon={<Copy />} onClick={onCopy} />
        <Action label="Copy on top" icon={<Layers2 />} onClick={onStack} />
        <Action label="Drop onto what is below" keys="D" icon={<ArrowDownToLine />} onClick={onDrop} />
        <Action label="Delete" keys="Del" icon={<Trash2 />} onClick={onDelete} />
      </div>
    </aside>
  );
}

/** Makes the rest of a row from its first copy. */
function Repeat({ onRepeat }: { onRepeat(times: number): void }) {
  const [times, setTimes] = useState('10');
  const n = Math.min(MOST_COPIES, Math.round(Number(times)));
  return (
    <Section title="Repeat this copy">
      <p className="text-muted-foreground">Move, turn or resize this copy first. Every new one goes on the same way.</p>
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (n > 0) onRepeat(n);
        }}
      >
        <input aria-label="How many more" inputMode="numeric" value={times} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setTimes(e.currentTarget.value.replace(/\D/g, ''))} className="h-8 w-14 rounded-lg bg-muted px-2 tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring/60" />
        <Button type="submit" size="default" disabled={!(n > 0)} className="flex-1 bg-emerald-700 text-xs text-white hover:bg-emerald-800">
          more times
        </Button>
      </form>
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Action({ label, keys, icon, onClick }: { label: string; keys?: string; icon: ReactNode; onClick(): void }) {
  return (
    <Button variant="ghost" size="icon" aria-label={label} title={keys ? `${label} (${keys})` : label} onClick={onClick}>
      {icon}
    </Button>
  );
}

/** A number to type; it takes effect on Enter or when left. */
function Field({ label, unit, value, signed, onSet }: { label: string; unit?: string; value: number; signed?: boolean; onSet(v: number): void }) {
  const [text, setText] = useState<string | null>(null);
  const set = () => {
    const v = Number(text);
    setText(null);
    if (text !== null && text.trim() !== '' && Number.isFinite(v) && (signed || v > 0) && Math.abs(v - value) > 1e-6) onSet(v);
  };
  return (
    <label className="flex flex-col gap-1 text-muted-foreground">
      {label}
      <span className="flex items-center rounded-lg bg-muted px-2 ring-ring/60 focus-within:ring-2">
        <input
          inputMode="decimal"
          value={text ?? fine.format(value)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setText(e.currentTarget.value)}
          onBlur={set}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.stopPropagation();
              setText(null);
              e.currentTarget.value = fine.format(value);
              requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
            }
          }}
          className="h-7 w-full min-w-0 bg-transparent text-foreground tabular-nums outline-none"
        />
        {unit}
      </span>
    </label>
  );
}

function Range({ label, unit, value, min, max, step, rest, onSlide }: { label: string; unit: string; value: number; min: number; max: number; step: number; rest: number; onSlide(v: number, done: boolean): void }) {
  const [held, setHeld] = useState<number | null>(null);
  useEffect(() => setHeld(null), [value]);
  const shown = held ?? value;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between">
        <span className="text-muted-foreground">{label}</span>
        <button type="button" title="Back to plain" disabled={shown === rest} onClick={() => onSlide(rest, true)} className="rounded-sm tabular-nums outline-none enabled:hover:underline focus-visible:ring-2 focus-visible:ring-ring">
          {fine.format(shown)}
          {unit}
        </button>
      </div>
      <Slider
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={[Math.min(max, Math.max(min, shown))]}
        onValueChange={([v]) => {
          setHeld(v);
          onSlide(v, false);
        }}
        onValueCommit={([v]) => onSlide(v, true)}
      />
    </div>
  );
}
