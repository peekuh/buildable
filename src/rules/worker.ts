/// <reference lib="webworker" />
import { type Evaluation, type RulesInput, evaluate } from './engine';

export interface WorkerRequest {
  seq: number;
  input: RulesInput;
}

export type WorkerResponse = { seq: number; evaluation: Evaluation } | { seq: number; error: string };

// Designs take tens of milliseconds; computing them off the main thread keeps drags smooth.
// Every request gets an answer, an error included, so the caller never waits forever.
self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  let response: WorkerResponse;
  try {
    response = { seq: e.data.seq, evaluation: evaluate(e.data.input) };
  } catch (err) {
    console.error(err);
    response = { seq: e.data.seq, error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(response);
};
