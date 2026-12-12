import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const POLL_MS = 50;

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** Tells a process from a later one that got the same pid. */
  started: string;
  command: string;
}

async function listProcesses(): Promise<ProcessInfo[]> {
  const ps = run("ps", ["-A", "-o", "pid=,ppid=,lstart=,comm="], { env: { ...process.env, LC_ALL: "C" } });
  const own = ps.child.pid;
  const { stdout } = await ps;
  return stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
      if (match === null) throw new Error(`Unexpected ps output: ${line}`);
      return { pid: Number(match[1]), ppid: Number(match[2]), started: match[3], command: match[4] };
    })
    .filter(({ pid }) => pid !== own);
}

export async function childrenOf(parent: number): Promise<ProcessInfo[]> {
  return (await listProcesses()).filter(({ ppid }) => ppid === parent);
}

/** Only processes below `ancestor`, so that other browsers on the machine are never touched. */
export async function descendantsOf(ancestor: number): Promise<ProcessInfo[]> {
  const all = await listProcesses();
  const found: ProcessInfo[] = [];
  let parents = new Set([ancestor]);
  while (parents.size > 0) {
    const children = all.filter(({ ppid }) => parents.has(ppid));
    found.push(...children);
    parents = new Set(children.map(({ pid }) => pid));
  }
  return found;
}

export async function stillRunning(processes: ProcessInfo[]): Promise<ProcessInfo[]> {
  const now = await listProcesses();
  return processes.filter((old) =>
    now.some(({ pid, started }) => pid === old.pid && started === old.started),
  );
}

export async function eventually(condition: () => boolean | Promise<boolean>, limitMs: number, what: string): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
