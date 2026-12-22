import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DurableStages, type DurableOptions } from '../src/durable.ts';
import { STAGES } from '../src/omega.ts';

interface FakeFetchCall {
  url: string;
  options: RequestInit;
  body: unknown;
}

function createFakeFetch(responses: Map<string, Response>) {
  const calls: FakeFetchCall[] = [];
  const fake: typeof globalThis.fetch = async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url;
    const options = init ?? {};
    const body = options?.body ? JSON.parse(String(init?.body)) : {};
    calls.push({ url, options, body });
    const key = JSON.stringify({ url, body });
    const response = responses.get(key);
    if (response) return response.clone();
    return new Response(JSON.stringify({ error: 'no matching response' }), { status: 404 });
  };
  return { fetch: fake, calls };
}

function createOpenAIResponse(content: string, stream = false): Response {
  if (stream) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        const chunk = { choices: [{ delta: { content } }] };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream' },
    });
  }
  return new Response(
    JSON.stringify({
      choices: [{ message: { content, role: 'assistant' } }],
    }),
    { headers: { 'content-type': 'application/json' } }
  );
}

function createToolCallResponse(toolName: string, toolCallId: string, stream = false): Response {
  const toolCall = {
    id: toolCallId,
    type: 'function',
    function: { name: toolName, arguments: '{}' },
  };
  if (stream) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        const chunk = { choices: [{ delta: { tool_calls: [toolCall] } }] };
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { 'content-type': 'text/event-stream' },
    });
  }
  return new Response(
    JSON.stringify({
      choices: [{ message: { tool_calls: [toolCall], role: 'assistant' } }],
    }),
    { headers: { 'content-type': 'application/json' } }
  );
}

function makeOptions(overrides: Partial<DurableOptions> = {}): DurableOptions {
  const stageFns: DurableOptions['stageFns'] = Object.fromEntries(
    STAGES.map(stage => [stage, async () => ({})])
  ) as DurableOptions['stageFns'];
  return {
    path: '',
    nightId: 'test-night',
    apiKey: 'fake-key',
    fetch: undefined,
    modelRetry: false,
    stageFns,
    recoverStaleAfterMs: 50,
    pollMs: 10,
    maxWaitMs: 2000,
    ...overrides,
  };
}

describe('DurableStages', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'durable-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  test('(a) fake model through Omega: run returns id and stage function called once', async () => {
    const dbPath = join(tempDir, 'test-a.sqlite');
    const stageCallCount: Record<string, number> = { scout: 0, saver: 0, medic: 0, reporter: 0 };
    const toolCallIds = new Map<string, number>();

    const customFetch = async (input: URL | RequestInfo, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const lastMessage = body.messages?.[body.messages.length - 1];
      const isToolMessage = lastMessage?.role === 'tool';
      const isStream = body.stream === true;

      if (isToolMessage) {
        return createOpenAIResponse('Done', isStream);
      }

      // Find first tool in body.tools
      const tools = body.tools ?? [];
      const firstTool = tools[0]?.function?.name ?? 'run_scout';
      const toolCallId = `call_${toolCallIds.get(firstTool) ?? 0}`;
      toolCallIds.set(firstTool, (toolCallIds.get(firstTool) ?? 0) + 1);
      return createToolCallResponse(firstTool, toolCallId, isStream);
    };

    const opts = makeOptions({
      path: dbPath,
      fetch: customFetch,
      maxWaitMs: 5000,
      stageFns: {
        scout: async () => { stageCallCount.scout++; return { repos: 3 }; },
        saver: async () => { stageCallCount.saver++; return { files: 5 }; },
        medic: async () => { stageCallCount.medic++; return { health: 'ok' }; },
        mender: async () => ({ openIssues: 0 }),
        reporter: async () => { stageCallCount.reporter++; return { lines: 10 }; },
      },
    });

    const durable = await DurableStages.open(opts);
    const id = await durable.run('scout', 1);
    durable.close();

    assert.ok(id, 'should return a run id');
    assert.strictEqual(stageCallCount.scout, 1, 'scout stage function should be called exactly once');
    assert.strictEqual(stageCallCount.saver, 0);
    assert.strictEqual(stageCallCount.medic, 0);
    assert.strictEqual(stageCallCount.reporter, 0);
  });

  test('(b) fetch that rejects: run returns within maxWaitMs + 1 second and does not throw', async () => {
    const dbPath = join(tempDir, 'test-b.sqlite');
    const startTime = Date.now();
    const maxWaitMs = 200;

    const rejectFetch: typeof fetch = async (_input: URL | RequestInfo, _init?: RequestInit): Promise<Response> => {
      throw new Error('network error');
    };

    const opts = makeOptions({
      path: dbPath,
      fetch: rejectFetch,
      maxWaitMs,
      stageFns: {
        scout: async () => { throw new Error('should not be called'); },
        saver: async () => ({ files: 5 }),
        medic: async () => ({ health: 'ok' }),
        mender: async () => ({ openIssues: 0 }),
        reporter: async () => ({ lines: 10 }),
      },
    });

    const durable = await DurableStages.open(opts);
    const id = await durable.run('scout', 1);
    durable.close();

    const elapsed = Date.now() - startTime;
    assert.ok(id, 'should return a run id even when fetch rejects');
    assert.ok(elapsed < maxWaitMs + 1000, `should complete within ${maxWaitMs + 1000}ms, took ${elapsed}ms`);
  });

  test('(c) fetch that never resolves, maxWaitMs 300: run returns within 2 seconds', async () => {
    const dbPath = join(tempDir, 'test-c.sqlite');
    const startTime = Date.now();
    const maxWaitMs = 300;

    const hangingFetch: typeof fetch = () => new Promise<Response>(() => {});

    const opts = makeOptions({
      path: dbPath,
      fetch: hangingFetch,
      maxWaitMs,
      stageFns: {
        scout: async () => { throw new Error('should not be called'); },
        saver: async () => ({ files: 5 }),
        medic: async () => ({ health: 'ok' }),
        mender: async () => ({ openIssues: 0 }),
        reporter: async () => ({ lines: 10 }),
      },
    });

    const durable = await DurableStages.open(opts);
    const id = await durable.run('scout', 1);
    durable.close();

    const elapsed = Date.now() - startTime;
    assert.ok(id, 'should return a run id even when fetch never resolves');
    assert.ok(elapsed < 2000, `should complete within 2000ms, took ${elapsed}ms`);
  });

  test('(d) cancelOtherNights: open with nightId A, submit unfinished run, close, open with nightId B, cancelOtherNights does not throw and no A record left', async () => {
    const dbPath = join(tempDir, 'test-d.sqlite');
    const maxWaitMs = 100;

    const neverResolvesFetch: typeof fetch = async (_input: URL | RequestInfo, _init?: RequestInit): Promise<Response> => new Promise<Response>(() => {});

    // First open with nightId A
    const optsA = makeOptions({
      path: dbPath,
      nightId: 'night-A',
      fetch: neverResolvesFetch,
      maxWaitMs,
      stageFns: {
        scout: async () => { throw new Error('should not be called'); },
        saver: async () => ({ files: 5 }),
        medic: async () => ({ health: 'ok' }),
        mender: async () => ({ openIssues: 0 }),
        reporter: async () => ({ lines: 10 }),
      },
    });

    const durableA = await DurableStages.open(optsA);
    const idA = await durableA.run('scout', 1);
    durableA.close();

    // Now open with nightId B
    const optsB = makeOptions({
      path: dbPath,
      nightId: 'night-B',
      fetch: neverResolvesFetch,
      maxWaitMs: 5000,
      stageFns: {
        scout: async () => ({ repos: 3 }),
        saver: async () => ({ files: 5 }),
        medic: async () => ({ health: 'ok' }),
        mender: async () => ({ openIssues: 0 }),
        reporter: async () => ({ lines: 10 }),
      },
    });

    const durableB = await DurableStages.open(optsB);
    await durableB.cancelOtherNights();
    durableB.close();

    // Reopen with nightId B to verify no A records remain queued/running
    const durableVerify = await DurableStages.open(optsB);
    const records = await durableVerify.getStore().list();
    durableVerify.close();

    const aRecordsQueuedOrRunning = records.filter(r => {
      const meta = r.metadata as { nightId?: string } | undefined;
      return meta?.nightId === 'night-A' && (r.status === 'queued' || r.status === 'running');
    });

    assert.strictEqual(aRecordsQueuedOrRunning.length, 0, 'no queued or running records for nightId A should remain');
  });
});
