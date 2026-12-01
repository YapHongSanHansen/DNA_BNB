import { useEffect, useId, useRef, useState } from "react";

export interface Series {
  label: string;
  color: string;
  points: { x: number; y: number }[];
  dashed?: boolean;
}

/**
 * Minimal responsive SVG line chart. Fixed aspect ratio (no layout shift), y-axis labels via
 * `formatY`, optional reference line (e.g. starting allocation).
 */
export function LineChart({
  series,
  xDomain,
  formatY,
  formatX,
  reference,
  height = 180,
  title,
}: {
  series: Series[];
  xDomain?: [number, number];
  formatY: (v: number) => string;
  formatX?: (v: number) => string;
  reference?: { y: number; label: string };
  height?: number;
  title: string;
}) {
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => e && setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = height;
  const pad = { l: W < 420 ? 56 : 68, r: 12, t: 12, b: formatX ? 22 : 10 };
  const all = series.flatMap((s) => s.points);
  const xs = all.map((p) => p.x);
  const ys = all.map((p) => p.y).concat(reference ? [reference.y] : []);
  const x0 = xDomain?.[0] ?? Math.min(...xs, 0);
  const x1 = xDomain?.[1] ?? Math.max(...xs, 1);
  let y0 = Math.min(...ys);
  let y1 = Math.max(...ys);
  if (!Number.isFinite(y0) || !Number.isFinite(y1)) {
    y0 = 0;
    y1 = 1;
  }
  const span = y1 - y0 || Math.abs(y1) * 0.02 || 1;
  y0 -= span * 0.12;
  y1 += span * 0.12;
  const sx = (x: number) => pad.l + ((x - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
  const sy = (y: number) => pad.t + (1 - (y - y0) / (y1 - y0)) * (H - pad.t - pad.b);
  const ticks = [y0 + (y1 - y0) * 0.15, y0 + (y1 - y0) * 0.5, y0 + (y1 - y0) * 0.85];

  return (
    <figure style={{ margin: 0 }}>
      <div ref={wrap} style={{ width: "100%", height: H, overflow: "hidden" }}>
      <svg className="chart" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${id}-t`}>
        <title id={`${id}-t`}>{title}</title>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={sy(t)} y2={sy(t)} stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <text x={pad.l - 8} y={sy(t) + 3} textAnchor="end">
              {formatY(t)}
            </text>
          </g>
        ))}
        {reference && (
          <line
            x1={pad.l}
            x2={W - pad.r}
            y1={sy(reference.y)}
            y2={sy(reference.y)}
            stroke="var(--text-3)"
            strokeDasharray="3 4"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {formatX && (
          <>
            <text x={pad.l} y={H - 6} textAnchor="start">
              {formatX(x0)}
            </text>
            <text x={W - pad.r} y={H - 6} textAnchor="end">
              {formatX(x1)}
            </text>
          </>
        )}
        {series.map((s) =>
          s.points.length === 0 ? null : (
            <g key={s.label}>
              <polyline
                fill="none"
                stroke={s.color}
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                strokeDasharray={s.dashed ? "5 4" : undefined}
                vectorEffect="non-scaling-stroke"
                points={s.points.map((p) => `${sx(p.x)},${sy(p.y)}`).join(" ")}
              />
              {s.points.length > 0 && (
                <circle cx={sx(s.points[s.points.length - 1]!.x)} cy={sy(s.points[s.points.length - 1]!.y)} r="3" fill={s.color} />
              )}
            </g>
          ),
        )}
      </svg>
      </div>
      <figcaption className="legend" style={{ marginTop: 8 }}>
        {series.map((s) => (
          <span key={s.label}>
            <i style={{ background: s.color }} aria-hidden="true" />
            {s.label}
          </span>
        ))}
        {reference && (
          <span>
            <i style={{ background: "var(--text-3)" }} aria-hidden="true" />
            {reference.label}
          </span>
        )}
      </figcaption>
    </figure>
  );
}
