import { execFile } from 'node:child_process';

export interface MenderTools {
  fetchJson(url: string): Promise<unknown>;
  run(
    cmd: string,
    args: string[],
    opts: { cwd?: string; timeoutMs: number },
  ): Promise<{ code: number; stdout: string }>;
  sleep(ms: number): Promise<void>;
}

export function realTools(): MenderTools {
  return {
    fetchJson: async (url: string): Promise<unknown> => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
          throw new Error(`fetch ${url} failed: ${res.status}`);
        }
        return res.json();
      } finally {
        clearTimeout(timeout);
      }
    },
    run: (
      cmd: string,
      args: string[],
      opts: { cwd?: string; timeoutMs: number },
    ): Promise<{ code: number; stdout: string }> =>
      new Promise<{ code: number; stdout: string }>((resolve) => {
        let settled = false;
        const finish = (code: number, stdout: string): void => {
          if (settled) return;
          settled = true;
          resolve({ code, stdout });
        };
        let stdout = '';
        const child = execFile(cmd, args, {
          cwd: opts.cwd,
          timeout: opts.timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 50 * 1024 * 1024,
        });
        child.stdout?.on('data', (chunk: Buffer): void => {
          stdout += chunk.toString('utf8');
        });
        child.stdin?.end();
        child.on('error', (): void => finish(1, stdout));
        child.on('exit', (code: number | null): void => { setTimeout(() => finish(code ?? 124, stdout), 200); });
      }),
    sleep: (ms: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  };
}