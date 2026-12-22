import { useEffect, useRef, useState } from 'react';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { type EditorState, type LngLat, type PlotEditor, edgeSetback } from '../editor';
import { edgeLength, localPlot } from '../editor/geometry';
import { type Look, type MassingLayer, createMassingLayer } from '../massing/layer';
import type { SiteAnalysis } from '../site/analyze';
import { ASSUMED_ROAD_M, type BuildingTypeId, type ZoneId } from './data';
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
}

export const DEFAULT_CHOICES: RuleChoices = { type: null, zone: 'P5', station: 'auto', design: 'A', showEnvelope: false, look: 'shape', maxFloors: {}, cut: null, previewCut: null, towerPlateM2: null, forms: {} };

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
}

/**
 * Applies the rules to the current plot and draws the chosen design with its allowed space.
 * The rules run in a worker: one evaluation at a time, always on the latest plot, so a drag stays
 * smooth while the designs follow it.
 */
export function useRules(map: MapLibreMap | null, editor: PlotEditor | null, state: EditorState, site: SiteAnalysis | null, choices: RuleChoices) {
  const plot = state.plot?.closed && state.issues.length === 0 ? state.plot : null;
  const stationFound = site?.station && site.station.distanceM <= STATION_RADIUS_M ? site.station : null;
  const nearStation = choices.station === 'auto' ? !!stationFound : choices.station === 'yes';
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);
  // The request in flight, and the newest one waiting for it to finish.
  const flightRef = useRef<{ seq: number; origin: LngLat } | null>(null);
  const queuedRef = useRef<{ input: RulesInput; origin: LngLat } | null>(null);
  const seqRef = useRef(0);

  const send = (job: { input: RulesInput; origin: LngLat }) => {
    const seq = ++seqRef.current;
    flightRef.current = { seq, origin: job.origin };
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
        setResult({ evaluation: e.data.evaluation, origin: flight.origin });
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
    const job = { input: { pts, controls, edges, zone: choices.zone, type, nearStation, maxFloors: choices.maxFloors, towerPlateM2: choices.towerPlateM2, forms: choices.forms }, origin: frame.origin };
    if (flightRef.current) queuedRef.current = job;
    else send(job);
  }, [plot, site, choices.zone, choices.type, nearStation, choices.maxFloors, choices.towerPlateM2, choices.forms]);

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

  const shownCut = choices.previewCut ?? choices.cut;
  useEffect(() => {
    if (!layerReady) return;
    const design = result?.evaluation.designs.find((d) => d.id === choices.design) ?? null;
    layerRef.current?.update(
      result && design
        ? {
            origin: result.origin,
            design: design.id,
            form: design.form,
            type: result.evaluation.type.id,
            look: choices.look,
            blocks: design.blocks,
            envelope: choices.showEnvelope ? design.envelope : [],
            cut: shownCut ? (design.cuts[shownCut] ?? null) : null,
            cutId: shownCut,
          }
        : null,
    );
  }, [layerReady, result, choices.design, choices.look, choices.showEnvelope, shownCut]);

  return { evaluation: result?.evaluation ?? null, error, hasPlot: !!plot && !!choices.type, nearStation, stationFound };
}
