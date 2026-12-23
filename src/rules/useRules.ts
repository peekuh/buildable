import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { type EditorState, type LngLat, type PlotEditor, edgeSetback } from '../editor';
import { edgeLength, frameAt, localPlot, toLocal } from '../editor/geometry';
import type { Own } from '../studio/own';
import { type Look, type MassingLayer, createMassingLayer } from '../massing/layer';
import type { SiteAnalysis } from '../site/analyze';
import { ASSUMED_ROAD_M, BUILDING_TYPES, type BuildingType, type BuildingTypeId, type ZoneId } from './data';
import { type Plan, planBlocks, shiftPlan } from './plan';
import type { FormId } from './forms';
import type { CutId, DesignId, EdgeInput, Evaluation, RulesInput } from './engine';
import type { WorkerRequest, WorkerResponse } from './worker';

export const STATION_RADIUS_M = 500;

export interface RuleChoices {
  /** Null until the user picks one: no designs are worked out before that. */
  type: BuildingTypeId | null;
  zone: ZoneId;
  /** 'auto' follows the stations found on the map. */
  station: 'auto' | 'yes' | 'no';
  design: DesignId;
  showEnvelope: boolean;
  look: Look;
  /** The user's floor cap per design; absent means as tall as the rules allow. */
  maxFloors: Partial<Record<DesignId, number>>;
  /** The rule whose cut of the allowed space is pinned in 3D, and the one being hovered. */
  cut: CutId | null;
  previewCut: CutId | null;
  /** Design A's tower floor plate chosen by the user, m²; null uses the type's typical size. */
  towerPlateM2: number | null;
  /** The building form picked per design; absent means the type's typical one. */
  forms: Partial<Record<DesignId, FormId>>;
  /** Buildings reshaped by hand; `origin` is where their local metres start from. */
  plans: Partial<Record<DesignId, { plan: Plan; origin: LngLat }>>;
  /** The building brought in from the Studio: design C. */
  own: Own | null;
}

export const DEFAULT_CHOICES: RuleChoices = { type: null, zone: 'P5', station: 'auto', design: 'A', showEnvelope: false, look: 'shape', maxFloors: {}, cut: null, previewCut: null, towerPlateM2: null, forms: {}, plans: {}, own: null };

export const TYPE_COLORS: Record<BuildingTypeId, string> = {
  condo: '#e8a66f',
  apartment: '#e4c06a',
  office: '#7fa8d6',
  hotel: '#c58fc9',
  retail: '#e48a8a',
};

interface Result {
  evaluation: Evaluation;
  origin: LngLat;
  /** The edits it was worked out from. */
  plans: RuleChoices['plans'];
}

interface Job {
  input: RulesInput;
  origin: LngLat;
  plans: RuleChoices['plans'];
}

/** The building on the map, for reshaping it by hand. */
export interface Building {
  plan: Plan;
  origin: LngLat;
  type: BuildingType;
  layer: MassingLayer;
  /** Shows a plan at once, without working out its figures; null goes back to the design. */
  preview(plan: Plan | null): void;
  /** Keeps a plan as this design's building; null returns it to its form. */
  keep(plan: Plan | null): void;
}

/**
 * Applies the rules to the current plot and draws the chosen design with its allowed space.
 * The rules run in a worker: one evaluation at a time, always on the latest plot, so a drag stays
 * smooth while the designs follow it.
 */
export function useRules(map: MapLibreMap | null, editor: PlotEditor | null, state: EditorState, site: SiteAnalysis | null, choices: RuleChoices, onChange: (next: Partial<RuleChoices>) => void) {
  const plot = state.plot?.closed && state.issues.length === 0 ? state.plot : null;
  const stationFound = site?.station && site.station.distanceM <= STATION_RADIUS_M ? site.station : null;
  const nearStation = choices.station === 'auto' ? !!stationFound : choices.station === 'yes';
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);
  // The request in flight, and the newest one waiting for it to finish.
  const flightRef = useRef<{ seq: number; job: Job } | null>(null);
  const queuedRef = useRef<Job | null>(null);
  const seqRef = useRef(0);

  const send = (job: Job) => {
    const seq = ++seqRef.current;
    flightRef.current = { seq, job };
    workerRef.current?.postMessage({ seq, input: job.input } satisfies WorkerRequest);
  };

  useEffect(() => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    // Whatever happened to the request in flight, move on to the newest one waiting.
    const next = () => {
      flightRef.current = null;
      const queued = queuedRef.current;
      queuedRef.current = null;
      if (queued) send(queued);
    };
    worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const flight = flightRef.current;
      if (!flight || flight.seq !== e.data.seq) return;
      if ('error' in e.data) {
        setResult(null);
        setError(e.data.error);
      } else {
        setResult({ evaluation: e.data.evaluation, origin: flight.job.origin, plans: flight.job.plans });
        setError(null);
      }
      next();
    };
    worker.onerror = (e) => {
      setResult(null);
      setError(e.message || 'The rules worker stopped.');
      next();
    };
    return () => {
      worker.terminate();
      workerRef.current = null;
      flightRef.current = null;
    };
  }, []);

  useEffect(() => {
    const type = choices.type;
    if (!plot || !type) {
      queuedRef.current = null;
      flightRef.current = null;
      setResult(null);
      setError(null);
      return;
    }
    const { frame, pts, controls } = localPlot(plot);
    const n = pts.length;
    const frontage = site && site.frontage.length === n ? site.frontage : null;
    const edges: EdgeInput[] = pts.map((a, i) => {
      const b = pts[(i + 1) % n];
      const front = plot.edgeKinds[i] === 'front';
      const entered = plot.edgeRoadWidths[i];
      const found = frontage?.[i] ?? null;
      return {
        kind: plot.edgeKinds[i],
        roadM: !front ? null : (entered ?? found?.estimatedWidthM ?? ASSUMED_ROAD_M),
        roadSource: !front ? null : entered != null ? 'entered' : found ? 'estimated' : 'assumed',
        roadName: front ? (found?.name ?? null) : null,
        userSetbackM: edgeSetback(plot, i),
        lengthM: edgeLength(a, b, controls[i] ?? null),
      };
    });
    // The plot's first corner is the origin; a building stays where it is when that corner moves.
    const plans = Object.fromEntries(Object.entries(choices.plans).map(([id, p]) => [id, shiftPlan(p.plan, toLocal(frame, p.origin))]));
    const { own } = choices;
    const [x, y] = own?.at ? toLocal(frame, own.at) : [0, 0];
    const mine = own?.at ? { key: own.key, solids: own.solids, parking: own.parking, turn: own.turn, x, y } : null;
    const job: Job = { plans: choices.plans, input: { pts, controls, edges, zone: choices.zone, type, nearStation, maxFloors: choices.maxFloors, towerPlateM2: choices.towerPlateM2, forms: choices.forms, plans, own: mine }, origin: frame.origin };
    if (flightRef.current) queuedRef.current = job;
    else send(job);
  }, [plot, site, choices.zone, choices.type, nearStation, choices.maxFloors, choices.towerPlateM2, choices.forms, choices.plans, choices.own]);

  // The massing layer goes on top of the editor's layers, so it must be added after them.
  const layerRef = useRef<MassingLayer | null>(null);
  const [layerReady, setLayerReady] = useState(false);
  useEffect(() => {
    if (!map || !editor) return;
    layerRef.current = createMassingLayer(map);
    setLayerReady(true);
    return () => {
      layerRef.current?.destroy();
      layerRef.current = null;
      setLayerReady(false);
    };
  }, [map, editor]);

  // While a block is dragged, and until its figures are in, the building shown is the draft.
  const [draft, setDraft] = useState<{ plan: Plan; kept: RuleChoices['plans'] | null } | null>(null);
  useEffect(() => {
    if (draft?.kept && result?.plans === draft.kept) setDraft(null);
  }, [draft, result]);
  const picked = result?.evaluation.designs.find((d) => d.id === choices.design) ?? null;
  const latest = useRef({ choices, onChange, origin: result?.origin });
  latest.current = { choices, onChange, origin: result?.origin };
  const preview = useCallback((plan: Plan | null) => setDraft(plan && { plan, kept: null }), []);
  const keep = useCallback((plan: Plan | null) => {
    const { choices, onChange, origin } = latest.current;
    if (!origin) return;
    const { [choices.design]: _, ...others } = choices.plans;
    const plans = plan ? { ...others, [choices.design]: { plan, origin } } : others;
    onChange({ plans });
    setDraft(plan && { plan, kept: plans });
  }, []);
  const building = useMemo<Building | null>(
    () =>
      layerReady && layerRef.current && result && picked && picked.id !== 'C' && picked.blocks.length
        ? { plan: draft?.plan ?? picked.plan, origin: result.origin, type: BUILDING_TYPES[result.evaluation.type.id], layer: layerRef.current, preview, keep }
        : null,
    [layerReady, result, picked, draft, preview, keep],
  );
  const draftBlocks = useMemo(() => (draft && result ? planBlocks(draft.plan, BUILDING_TYPES[result.evaluation.type.id]) : null), [draft, result]);

  const shownCut = choices.previewCut ?? choices.cut;
  useEffect(() => {
    if (!layerReady) return;
    const design = result?.evaluation.designs.find((d) => d.id === choices.design) ?? null;
    // Where the user's own building stands comes straight from the drag, ahead of its figures.
    const { own } = choices;
    const [x, y] = result && own?.at ? toLocal(frameAt(result.origin), own.at) : [0, 0];
    layerRef.current?.update(
      result && design
        ? {
            origin: result.origin,
            design: design.id,
            form: design.form,
            type: result.evaluation.type.id,
            look: choices.look,
            blocks: draftBlocks ?? design.blocks,
            own: design.id === 'C' && own ? { key: own.key, solids: own.solids, turn: own.turn, x, y } : null,
            envelope: choices.showEnvelope ? design.envelope : [],
            cut: shownCut ? (design.cuts[shownCut] ?? null) : null,
            cutId: shownCut,
          }
        : null,
    );
  }, [layerReady, result, choices.design, choices.look, choices.showEnvelope, choices.own, shownCut, draftBlocks]);

  return { building, layer: layerReady ? layerRef.current : null, origin: result?.origin ?? null, evaluation: result?.evaluation ?? null, error, hasPlot: !!plot && !!choices.type, nearStation, stationFound };
}
