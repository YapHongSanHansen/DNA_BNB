import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Files larger than this are treated as malformed (defensive: written by another app). */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface FileResult<T> {
  value?: T;
  error?: string;
}

/** Read and parse a JSON object file. Absence -> {} ; malformed -> { error }. Never throws. */
export function readJsonFile<T = Record<string, unknown>>(path: string): FileResult<T> {
  try {
    const st = statSync(path);
    if (!st.isFile()) return {};
    if (st.size > MAX_FILE_BYTES) return { error: "file too large" };
    const v = JSON.parse(readFileSync(path, "utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "not a JSON object" };
    return { value: v as T };
  } catch (e: any) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return {};
    return { error: e instanceof SyntaxError ? "malformed JSON" : "unreadable" };
  }
}

const JUDGE_FILE = /^(0x[0-9a-fA-F]{64})-([01])\.json$/;

export interface JudgeFile {
  file: string;
  matchId: string;
  side: number;
  report?: Record<string, unknown>;
  error?: string;
}

/** All Judge.ai files in DNA_DATA_DIR/judge, optionally only those of one match. */
export function listJudgeFiles(dataDir: string, matchId?: string): JudgeFile[] {
  const dir = join(dataDir, "judge");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: JudgeFile[] = [];
  for (const name of names) {
    const m = JUDGE_FILE.exec(name);
    if (!m) continue;
    const id = m[1].toLowerCase();
    if (matchId && id !== matchId.toLowerCase()) continue;
    const r = readJsonFile(join(dir, name));
    if (!r.value && !r.error) continue;
    out.push({ file: name, matchId: id, side: Number(m[2]), report: r.value, error: r.error });
  }
  return out.sort((a, b) => (a.matchId === b.matchId ? a.side - b.side : a.matchId < b.matchId ? -1 : 1));
}

export interface AgentMemoryFile {
  agentId?: string;
  strategyVersions?: unknown[];
  decisions?: unknown[];
}

export function readAgentMemory(dataDir: string, agentId: string): FileResult<AgentMemoryFile> {
  if (!/^\d+$/.test(agentId)) return { error: "bad agentId" };
  return readJsonFile<AgentMemoryFile>(join(dataDir, "agents", agentId, "memory.json"));
}
