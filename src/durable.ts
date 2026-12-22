import {
  DurableRunController,
  DurableRunWorker,
  SqliteDurableRunStore,
  type AgentSpec,
  type DurableRunRecord,
} from '@future-agi/omega-core';
import { createNightOmega, type CreateNightOmegaOpts, type Stage } from './omega.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface DurableOptions {
  path: string;
  nightId: string;
  apiKey: string;
  fetch?: typeof fetch;
  modelRetry?: boolean;
  stageFns: CreateNightOmegaOpts['stageFns'];
  recoverStaleAfterMs: number;
  pollMs: number;
  maxWaitMs: number;
}

export class DurableStages {
  private controller: DurableRunController;
  private worker: DurableRunWorker;
  private store: SqliteDurableRunStore;
  private agents: Record<Stage, AgentSpec>;
  private readonly nightId: string;
  private readonly maxWaitMs: number;
  private readonly pollMs: number;
  private closed = false;

  private constructor(
    controller: DurableRunController,
    worker: DurableRunWorker,
    store: SqliteDurableRunStore,
    agents: Record<Stage, AgentSpec>,
    nightId: string,
    maxWaitMs: number,
    pollMs: number
  ) {
    this.controller = controller;
    this.worker = worker;
    this.store = store;
    this.agents = agents;
    this.nightId = nightId;
    this.maxWaitMs = maxWaitMs;
    this.pollMs = pollMs;
  }

  static async open(opts: DurableOptions): Promise<DurableStages> {
    const { path, nightId, apiKey, fetch, modelRetry, stageFns, recoverStaleAfterMs, pollMs, maxWaitMs } = opts;

    // Ensure the directory exists
    mkdirSync(dirname(path), { recursive: true });

    const store = await SqliteDurableRunStore.open(path);
    const { runtime, agents } = createNightOmega({
      apiKey,
      stageFns,
      fetch,
      modelRetry,
    });

    const controller = new DurableRunController({ runtime, store });
    const worker = new DurableRunWorker({ controller, recoverStaleAfterMs });

    return new DurableStages(controller, worker, store, agents, nightId, maxWaitMs, pollMs);
  }

  async cancelOtherNights(): Promise<void> {
    if (this.closed) return;

    const records = await this.store.list();
    for (const record of records) {
      const metadata = record.metadata as { nightId?: string } | undefined;
      if (metadata?.nightId !== this.nightId && (record.status === 'queued' || record.status === 'running')) {
        try {
          await this.controller.cancel(record.id, 'different nightId');
        } catch {
          // Ignore errors as per spec
        }
      }
    }
  }

  async run(stage: Stage, round: number, maxWaitMs = this.maxWaitMs): Promise<string | null> {
    if (this.closed) return null;

    const agent = this.agents[stage];
    const metadata = { nightId: this.nightId, round, stage };

    const same = (r: DurableRunRecord) => {
      const m = r.metadata as { nightId?: string; round?: number; stage?: string } | undefined;
      return m?.nightId === this.nightId && m?.round === round && m?.stage === stage &&
        (r.status === 'queued' || r.status === 'running');
    };

    const created = await this.controller.submitIfAbsent(
      agent,
      { input: 'Run your stage.' },
      (runs) => runs.some(same),
      { metadata }
    );

    let id: string | undefined = created?.id;

    if (!id) {
      const records = await this.store.list();
      const match = records.find(same);
      if (match) {
        id = match.id;
      }
    }

    if (!id) {
      return null;
    }

    const deadline = Date.now() + maxWaitMs;

    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;

      const timer = new AbortController();
      let idle = false;
      const workerPromise = this.worker.runOnce().then((r) => { idle = r === undefined; }, () => undefined);
      const delayPromise = delay(remaining, undefined, { signal: timer.signal }).catch(() => undefined);

      await Promise.race([workerPromise, delayPromise]);
      timer.abort();

      if (idle) {
        await delay(Math.min(this.pollMs, remaining));
      }

      const record = await this.store.get(id);
      if (record && (record.status === 'succeeded' || record.status === 'failed' || record.status === 'cancelled')) {
        return id;
      }
    }

    // Deadline reached: cancel and return id
    try {
      await this.controller.cancel(id, 'deadline');
    } catch {
      // Ignore error
    }
    return id;
  }

  close(): void {
    if (!this.closed) {
      this.store.close();
      this.closed = true;
    }
  }

  getStore(): SqliteDurableRunStore {
    return this.store;
  }
}