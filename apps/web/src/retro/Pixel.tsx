import { memo } from "react";
import type { Sprite } from "./sprites";

const FILL: Record<string, string> = {
  "0": "var(--px0)",
  "1": "var(--px1)",
  "2": "var(--px2)",
  "3": "var(--px3)",
};

/**
 * Renders a sprite as crisp SVG rectangles. Horizontal runs of the same shade are merged
 * into one rect to keep the DOM small. `scale` is the CSS pixel size of one sprite pixel.
 */
export const Pixel = memo(function Pixel({
  sprite,
  scale = 4,
  className,
  flip = false,
  title,
}: {
  sprite: Sprite;
  scale?: number;
  className?: string;
  flip?: boolean;
  title?: string;
}) {
  const h = sprite.length;
  const w = Math.max(...sprite.map((r) => r.length));
  const rects: JSX.Element[] = [];
  sprite.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const c = row[x]!;
      if (c === ".") {
        x++;
        continue;
      }
      let run = 1;
      while (x + run < row.length && row[x + run] === c) run++;
      rects.push(<rect key={`${x}-${y}`} x={x} y={y} width={run} height={1} fill={FILL[c] ?? FILL["3"]} />);
      x += run;
    }
  });
  return (
    <svg
      className={className}
      width={w * scale}
      height={h * scale}
      viewBox={`0 0 ${w} ${h}`}
      shapeRendering="crispEdges"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      style={flip ? { transform: "scaleX(-1)" } : undefined}
    >
      {rects}
    </svg>
  );
});
