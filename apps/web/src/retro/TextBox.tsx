import { useEffect, useRef, useState, type ReactNode } from "react";

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * Retro dialogue box with a typewriter effect. `pages` are shown one at a time; clicking,
 * Enter, Space or "A" finishes the current page or advances. Calls `onDone` after the last.
 */
export function TextBox({
  pages,
  onDone,
  children,
  speedMs = 28,
  autoFocus = true,
}: {
  pages: string[];
  onDone?: () => void;
  children?: ReactNode;
  speedMs?: number;
  autoFocus?: boolean;
}) {
  const [page, setPage] = useState(0);
  const [shown, setShown] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const text = pages[page] ?? "";
  const done = shown >= text.length;

  useEffect(() => {
    setPage(0);
    setShown(reducedMotion() ? (pages[0]?.length ?? 0) : 0);
  }, [pages]);

  useEffect(() => {
    if (done) return;
    const id = window.setTimeout(() => setShown((n) => n + 1), speedMs);
    return () => window.clearTimeout(id);
  }, [shown, done, speedMs]);

  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus, page]);

  const advance = () => {
    if (!done) return setShown(text.length);
    if (page + 1 < pages.length) {
      setPage(page + 1);
      setShown(reducedMotion() ? (pages[page + 1]?.length ?? 0) : 0);
    } else {
      onDone?.();
    }
  };

  const last = page === pages.length - 1;
  return (
    <div
      ref={ref}
      className="rt-textbox"
      role="button"
      tabIndex={0}
      aria-live="polite"
      aria-label={`${text}. Press Enter to continue.`}
      onClick={advance}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " " || e.key.toLowerCase() === "a") {
          e.preventDefault();
          advance();
        }
      }}
    >
      <span className="rt-corner tl" />
      <span className="rt-corner tr" />
      <span className="rt-corner bl" />
      <span className="rt-corner br" />
      <p className="rt-text">{text.slice(0, shown)}</p>
      {done && (!last || onDone) && <span className="rt-next" aria-hidden>▼</span>}
      {done && last && children}
    </div>
  );
}
