/// <reference lib="webworker" />
import { type Evaluation, type RulesInput, evaluate } from './engine';

export interface WorkerRequest {
  seq: number;
  input: RulesInput;
}

export interface WorkerResponse {
  seq: number;
  evaluation: Evaluation;
  ms: number;
}

// Designs take tens of milliseconds; computing them off the main thread keeps drags smooth.
self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const started = performance.now();
  const evaluation = evaluate(e.data.input);
  const response: WorkerResponse = { seq: e.data.seq, evaluation, ms: performance.now() - started };
  self.postMessage(response);
};
