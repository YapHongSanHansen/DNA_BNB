/**
 * Encrypted-at-rest preimage store. One file per (matchId, side) under
 * DNA_DATA_DIR/keeper-<role>/, sealed with AES-256-GCM (key: KEEPER_STORAGE_KEY, 32-byte hex).
 * The (matchId, side) pair is bound as additional authenticated data, so a file cannot be
 * swapped onto another battle seat without failing authentication.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Hex } from "viem";
import type { IntakeBundle } from "./bundle.js";

export interface StoredRecord {
  matchId: Hex; // lowercase
  side: 0 | 1;
  agentId: string;
  strategyCommit: Hex;
  tradeCommits: [Hex, Hex, Hex];
  bundle: IntakeBundle;
  receipts: { primary?: Hex; backup?: Hex };
  storedAt: string;
}

interface Envelope {
  v: 1;
  alg: "aes-256-gcm";
  iv: string;
  tag: string;
  data: string;
}

export function parseStorageKey(hex: string | undefined): Buffer {
  const h = (hex ?? "").trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new Error("KEEPER_STORAGE_KEY must be 32 bytes of hex (openssl rand -hex 32)");
  return Buffer.from(h, "hex");
}

export function seal(key: Buffer, aad: string, plaintext: string): Envelope {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return { v: 1, alg: "aes-256-gcm", iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
}

export function open(key: Buffer, aad: string, env: Envelope): string {
  if (env.v !== 1 || env.alg !== "aes-256-gcm") throw new Error("unsupported envelope");
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
  d.setAAD(Buffer.from(aad, "utf8"));
  d.setAuthTag(Buffer.from(env.tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(env.data, "base64")), d.final()]).toString("utf8");
}

const recKey = (matchId: string, side: number) => `${matchId.toLowerCase()}-${side}`;

export class BundleStore {
  private readonly mem = new Map<string, StoredRecord>();

  constructor(
    private readonly dir: string,
    private readonly key: Buffer,
    private readonly onError: (msg: string) => void = () => {},
  ) {
    mkdirSync(dir, { recursive: true });
    this.load();
  }

  private load() {
    for (const f of readdirSync(this.dir)) {
      const m = /^(0x[0-9a-f]{64})-([01])\.json$/.exec(f);
      if (!m) continue;
      try {
        const env = JSON.parse(readFileSync(join(this.dir, f), "utf8")) as Envelope;
        const rec = JSON.parse(open(this.key, recKey(m[1]!, Number(m[2])), env)) as StoredRecord;
        this.mem.set(recKey(rec.matchId, rec.side), rec);
      } catch {
        this.onError(`store: cannot decrypt ${f} (wrong KEEPER_STORAGE_KEY or corrupted file)`);
      }
    }
  }

  get(matchId: string, side: number): StoredRecord | undefined {
    return this.mem.get(recKey(matchId, side));
  }

  /** Both sides' records for a match, or undefined if either side is missing. */
  pair(matchId: string): [StoredRecord, StoredRecord] | undefined {
    const a = this.get(matchId, 0);
    const b = this.get(matchId, 1);
    return a && b ? [a, b] : undefined;
  }

  put(rec: StoredRecord): void {
    const k = recKey(rec.matchId, rec.side);
    const env = seal(this.key, k, JSON.stringify(rec));
    const file = join(this.dir, `${k}.json`);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(env), { mode: 0o600 });
    renameSync(tmp, file);
    this.mem.set(k, rec);
  }

  matchIds(): Hex[] {
    return [...new Set([...this.mem.values()].map((r) => r.matchId))];
  }
}
