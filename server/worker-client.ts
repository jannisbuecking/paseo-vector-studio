import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, unlinkSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { FIG_WORKER_PY } from "./fig-worker-source";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const WORKER_SCRIPT_PATH = join(tmpdir(), `paseo-vector-studio-worker-${process.pid}.py`);
const IS_WIN = process.platform === "win32";

interface LaunchSpec {
  cmd: string;
  args: string[];
  label: string;
}

function buildExtraPathDirs(): string[] {
  const home = homedir();
  if (IS_WIN) {
    return [
      join(home, ".local", "bin"),
      join(home, ".cargo", "bin"),
      process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "uv") : "",
      process.env.APPDATA ? join(process.env.APPDATA, "uv") : "",
    ].filter(Boolean);
  }
  return [
    join(home, ".local", "bin"),
    join(home, ".cargo", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
}

function findUvBinary(): string | null {
  const exe = IS_WIN ? "uv.exe" : "uv";
  const home = homedir();
  const candidates = [
    process.env.UV_BIN,
    join(home, ".local", "bin", exe),
    join(home, ".cargo", "bin", exe),
    ...(IS_WIN
      ? [
          process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "uv", exe) : undefined,
          process.env.APPDATA ? join(process.env.APPDATA, "uv", exe) : undefined,
        ]
      : ["/opt/homebrew/bin/uv", "/usr/local/bin/uv", "/usr/bin/uv"]),
  ].filter((c): c is string => Boolean(c));

  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }

  // Check if uv is on PATH
  const probe = spawnSync(IS_WIN ? "uv.exe" : "uv", ["--version"], { stdio: "ignore", timeout: 3000 });
  if (probe.status === 0) return IS_WIN ? "uv.exe" : "uv";
  return null;
}

function findSystemPythonWithPyMuPDF(): LaunchSpec | null {
  const candidates: Array<{ cmd: string; prefix: string[] }> = IS_WIN
    ? [
        { cmd: "py", prefix: ["-3"] },
        { cmd: "python", prefix: [] },
        { cmd: "python3", prefix: [] },
      ]
    : [
        { cmd: "python3", prefix: [] },
        { cmd: "python", prefix: [] },
      ];

  for (const cand of candidates) {
    const probe = spawnSync(cand.cmd, [...cand.prefix, "-c", "import pymupdf"], {
      stdio: "ignore",
      timeout: 5000,
    });
    if (probe.status === 0) {
      return {
        cmd: cand.cmd,
        args: [...cand.prefix, WORKER_SCRIPT_PATH],
        label: `${cand.cmd} (system PyMuPDF)`,
      };
    }
  }
  return null;
}

function resolveLaunchSpec(): LaunchSpec {
  const uvBin = findUvBinary();
  if (uvBin) {
    return {
      cmd: uvBin,
      args: ["run", "--with", "pymupdf", "--with", "pymupdf-fonts", "python", WORKER_SCRIPT_PATH],
      label: `uv (${uvBin})`,
    };
  }
  const sysPy = findSystemPythonWithPyMuPDF();
  if (sysPy) return sysPy;

  throw new Error(
    "Vector Studio requires either 'uv' (https://docs.astral.sh/uv/) or Python 3 with 'pymupdf' installed (pip install pymupdf pymupdf-fonts).",
  );
}

export class FigureWorkerClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, PendingRequest>();
  private seq = 0;
  private starting: Promise<void> | null = null;
  private stderrTail = "";
  private launchSpec: LaunchSpec | null = null;

  async call<T>(cmd: string, payload: Record<string, unknown>, timeoutMs = 45_000): Promise<T> {
    await this.ensureStarted();
    const proc = this.proc;
    if (!proc || proc.killed) {
      throw new Error("Vector Studio worker process is not running.");
    }

    const id = `req_${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Self-heal: terminate a wedged worker so subsequent requests spin up a clean process
        this.resetWorker(`Timed out on '${cmd}' (${timeoutMs}ms)`);
        reject(new Error(`Vector Studio worker timed out on '${cmd}' (${timeoutMs}ms)`));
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

  private resetWorker(reason: string): void {
    const child = this.proc;
    this.proc = null;
    if (child && !child.killed) {
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
    }
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  private async ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      await writeFile(WORKER_SCRIPT_PATH, FIG_WORKER_PY, "utf8");
      const spec = this.launchSpec ?? resolveLaunchSpec();
      this.launchSpec = spec;
      const extraPath = buildExtraPathDirs().join(delimiter);
      const envPath = process.env.PATH ? `${extraPath}${delimiter}${process.env.PATH}` : extraPath;

      const child = spawn(spec.cmd, spec.args, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: "utf-8",
          PYTHONUTF8: "1",
          PATH: envPath,
        },
      });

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
            entry.reject(new Error(msg.error || "Unknown Vector Studio worker error"));
          }
        } catch {
          // Ignore non-JSON stdout lines (e.g. uv status chatter)
        }
      });

      child.stderr.on("data", (chunk: Buffer) => {
        this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-2000);
      });

      child.on("exit", (code, signal) => {
        const reason = `Vector Studio worker exited (code=${code}, signal=${signal}). ${this.stderrTail.trim()}`.trim();
        for (const [id, entry] of this.pending.entries()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(reason));
          this.pending.delete(id);
        }
        if (this.proc === child) this.proc = null;
      });

      child.on("error", (err) => {
        this.launchSpec = null;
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
    this.resetWorker("Vector Studio worker disposed");
    try {
      if (existsSync(WORKER_SCRIPT_PATH)) unlinkSync(WORKER_SCRIPT_PATH);
    } catch {
      // Ignore cleanup failure
    }
  }
}
