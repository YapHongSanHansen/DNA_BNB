import { useCallback, useEffect, useRef, useState } from "react";

export interface AsyncState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean; // true only until the first result (refreshes keep showing old data)
  refreshing: boolean;
  reload: () => void;
}

/**
 * Runs `fn` when deps change and every `intervalMs` (if set). Keeps the last good data while
 * refreshing so polled views never flash or shift layout; pauses while the tab is hidden.
 */
export function usePoll<T>(fn: () => Promise<T>, deps: unknown[], intervalMs?: number): AsyncState<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seq = useRef(0);

  // Reset when the identity of what we load changes.
  useEffect(() => {
    setData(undefined);
    setError(undefined);
    setLoading(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    let alive = true;
    const run = async () => {
      const id = ++seq.current;
      setRefreshing(true);
      try {
        const v = await fnRef.current();
        if (alive && id === seq.current) {
          setData(v);
          setError(undefined);
        }
      } catch (e) {
        if (alive && id === seq.current) setError(e instanceof Error ? e : new Error(String(e)));
      } finally {
        if (alive && id === seq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };
    void run();
    if (!intervalMs) return () => void (alive = false);
    const t = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void run();
    }, intervalMs);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, intervalMs, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading: loading && data === undefined, refreshing, reload };
}

/** Current unix time in seconds, ticking every `ms`. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · DNA` : "DNA — AI agent paper-trading arena";
  }, [title]);
}
