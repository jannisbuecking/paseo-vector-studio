import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { FIG_WORKER_PY } from "./fig-worker-source";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const WORKER_SCRIPT_PATH = join(tmpdir(), `paseo-figure-editor-worker-${process.pid}.py`);

function findUvBinary(): string {
  const candidates = [
    process.env.UV_BIN,
    join(homedir(), ".local", "bin", "uv"),
    join(homedir(), ".cargo", "bin", "uv"),
    "/usr/local/bin/uv",
    "/opt/homebrew/bin/uv",
    "uv",
  ].filter((c): c is string => Boolean(c));

  for (const bin of candidates) {
    if (bin === "uv" || existsSync(bin)) return bin;
  }
  return "uv";
}

export class FigureWorkerClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, PendingRequest>();
  private seq = 0;
  private starting: Promise<void> | null = null;
  private stderrTail = "";

  async call<T>(cmd: string, payload: Record<string, unknown>, timeoutMs = 45_000): Promise<T> {
    await this.ensureStarted();
    const proc = this.proc;
    if (!proc || proc.killed) {
      throw new Error("Figure worker process is not running.");
    }

    const id = `req_${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Figure worker timed out on '${cmd}' (${timeoutMs}ms)`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
        reject,
        timer,
      });

      const line = JSON.stringify({ id, cmd, payload }) + "\n";
      proc.stdin.write(line, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  private async ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      await writeFile(WORKER_SCRIPT_PATH, FIG_WORKER_PY, "utf8");
      const uvBin = findUvBinary();
      const child = spawn(
        uvBin,
        ["run", "--with", "pymupdf", "--with", "pymupdf-fonts", "python3", WORKER_SCRIPT_PATH],
        {
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...process.env,
            PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH ?? ""}`,
          },
        },
      );

      this.proc = child;
      this.stderrTail = "";

      const rl = createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        if (!line.trim()) return;
        try {
          const msg = JSON.parse(line) as { id?: string; ok?: boolean; result?: unknown; error?: string };
          const reqId = msg.id;
          if (!reqId) return;
          const entry = this.pending.get(reqId);
          if (!entry) return;
          clearTimeout(entry.timer);
          this.pending.delete(reqId);
          if (msg.ok) {
            entry.resolve(msg.result);
          } else {
            entry.reject(new Error(msg.error || "Unknown figure worker error"));
          }
        } catch {
          // Ignore non-JSON stdout lines (e.g. uv status chatter)
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-2000);
      });

      child.on("exit", (code, signal) => {
        const reason = `Figure worker exited (code=${code}, signal=${signal}). ${this.stderrTail.trim()}`.trim();
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(reason));
          this.pending.delete(id);
        }
        if (this.proc === child) this.proc = null;
      });

      child.on("error", (err) => {
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(err);
          this.pending.delete(id);
        }
        if (this.proc === child) this.proc = null;
      });
    })();

    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  dispose(): void {
    const child = this.proc;
    this.proc = null;
    if (child && !child.killed) {
      child.kill("SIGTERM");
    }
    try {
      if (existsSync(WORKER_SCRIPT_PATH)) unlinkSync(WORKER_SCRIPT_PATH);
    } catch {
      // Ignore cleanup failure
    }
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Figure worker disposed"));
      this.pending.delete(id);
    }
  }
}
