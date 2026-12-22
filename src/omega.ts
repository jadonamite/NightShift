import {
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  tool,
  jsonObjectSchema,
  ChatCompletionsCompatibleProvider,
  DurableRunController,
  DurableRunWorker,
  SqliteDurableRunStore,
  InMemoryTraceSink,
  type AgentSpec,
  type DurableRunRecord,
  type DurableRunStatus,
  type JsonValue,
} from '@future-agi/omega-core';
import { NIM_MODEL, NIM_BASE_URL } from './config.js';

export type Stage = 'scout' | 'saver' | 'medic' | 'mender' | 'reporter';
export const STAGES: readonly Stage[] = ['scout', 'saver', 'medic', 'mender', 'reporter'];

export interface CreateNightOmegaOpts {
  apiKey: string;
  stageFns: Record<Stage, () => Promise<Record<string, number | string | boolean>>>;
  fetch?: typeof fetch;
  modelRetry?: boolean;
  timeoutMs?: number;
}

export interface AskModelOpts {
  apiKey: string;
  prompt: string;
  fetch?: typeof fetch;
  modelRetry?: boolean;
  timeoutMs?: number;
}

/**
 * Build one Omega runtime plus one AgentSpec per stage. Each stage agent has exactly
 * one tool `run_<stage>` that awaits stageFns[stage]() and returns its short summary.
 * Instructions tell the model to call its tool exactly once, then answer with one short
 * sentence that summarises the counts; never invent numbers.
 */
export function createNightOmega(opts: CreateNightOmegaOpts): {
  runtime: OmegaRuntime;
  agents: Record<Stage, AgentSpec>;
} {
  const { apiKey, stageFns, fetch, modelRetry = false, timeoutMs = 90_000 } = opts;

  const providers = new ProviderRegistry().register(
    new ChatCompletionsCompatibleProvider({
      id: 'nim',
      model: NIM_MODEL,
      baseUrl: NIM_BASE_URL,
      apiKey,
      timeoutMs,
      fetch,
    }),
  );

  const tools = new ToolRegistry();
  const agents: Record<Stage, AgentSpec> = {} as Record<Stage, AgentSpec>;

  for (const stage of STAGES) {
    const toolName = `run_${stage}`;
    const stageFn = stageFns[stage];
    const t = tool({
      name: toolName,
      description: `Run the ${stage} stage and return a short counts summary.`,
      inputSchema: jsonObjectSchema({}),
      execute: async () => {
        try {
          const summary = await stageFn();
          return summary as unknown as JsonValue;
        } catch (e) {
          throw new Error('stage failed');
        }
      },
    });
    tools.register(t);

    agents[stage] = {
      id: stage,
      name: stage.charAt(0).toUpperCase() + stage.slice(1),
      instructions: `You are the ${stage} stage of Lantern. You have exactly one tool: ${toolName}. Call it exactly once, then answer with one short sentence that summarises the counts it returns. Never invent numbers. Do not call any other tool.`,
      model: 'nim',
      tools: [toolName],
    };
  }

  const runtime = new OmegaRuntime({
    providers,
    tools,
    maxTurns: 4,
    autoTracing: false,
    trace: new InMemoryTraceSink(),
    modelRetry,
  });

  return { runtime, agents };
}

/**
 * Run a tool-less `summariser` agent on a fresh runtime and return its text content.
 * Throws on empty text.
 */
export async function askModel(opts: AskModelOpts): Promise<string> {
  const { apiKey, prompt, fetch, modelRetry = false, timeoutMs = 90_000 } = opts;

  const providers = new ProviderRegistry().register(
    new ChatCompletionsCompatibleProvider({
      id: 'nim',
      model: NIM_MODEL,
      baseUrl: NIM_BASE_URL,
      apiKey,
      timeoutMs,
      fetch,
    }),
  );

  const tools = new ToolRegistry();
  const runtime = new OmegaRuntime({
    providers,
    tools,
    maxTurns: 4,
    autoTracing: false,
    trace: new InMemoryTraceSink(),
    modelRetry,
  });

  const agent: AgentSpec = {
    id: 'summariser',
    name: 'Summariser',
    instructions: 'You are a summarising assistant. Answer with a short plain sentence based only on the structured results given to you. Do not invent numbers.',
    model: 'nim',
    tools: [],
  };

  const output = await runtime.run(agent, { input: prompt });
  const text = typeof output.content === 'string' ? output.content : '';
  if (!text) throw new Error('summariser returned empty text');
  return text;
}
