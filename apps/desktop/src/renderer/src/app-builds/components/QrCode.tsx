import qrcode from 'qrcode-generator';
import { useMemo } from 'react';

/**
 * A QR code drawn as SVG rectangles (PLAN-069): scanned with a phone to install a build.
 * No HTML is injected; the matrix comes from qrcode-generator (MIT, pinned).
 */
export function QrCode({
  value,
  size = 168,
  label,
}: {
  value: string;
  size?: number;
  label: string;
}) {
  const cells = useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(value);
    code.make();
    const count = code.getModuleCount();
    const dark: [number, number][] = [];
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) if (code.isDark(row, col)) dark.push([row, col]);
    }
    return { count, dark };
  }, [value]);
  const margin = 2;
  const total = cells.count + margin * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${total} ${total}`}
      shapeRendering="crispEdges"
      className="rounded bg-white"
      data-testid="app-build-qr"
    >
      <rect width={total} height={total} fill="#fff" />
      {cells.dark.map(([row, col]) => (
        <rect
          key={`${row}-${col}`}
          x={col + margin}
          y={row + margin}
          width={1}
          height={1}
          fill="#000"
        />
      ))}
    </svg>
  );
}
