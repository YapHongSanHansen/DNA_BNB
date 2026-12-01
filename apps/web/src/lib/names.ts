import { useEffect, useState } from "react";
import { readDisplayName } from "./chain";

/** Cached agentId → `.ai` display name lookups for list views (registry reads, multicall-batched). */
const cache = new Map<string, Promise<string>>();

export function agentName(id: string): Promise<string> {
  let p = cache.get(id);
  if (!p) {
    p = readDisplayName(BigInt(id)).catch(() => {
      cache.delete(id);
      return "";
    });
    cache.set(id, p);
  }
  return p;
}

export function useAgentNames(ids: (string | null | undefined)[]): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  const key = [...new Set(ids.filter((x): x is string => !!x && x !== "0"))].sort().join(",");
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const list = key.split(",");
    void Promise.all(list.map(async (id) => [id, await agentName(id)] as const)).then((pairs) => {
      if (alive) setNames((cur) => ({ ...cur, ...Object.fromEntries(pairs) }));
    });
    return () => void (alive = false);
  }, [key]);
  return names;
}
