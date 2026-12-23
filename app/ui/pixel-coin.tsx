export function PixelCoin({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 8 12" shapeRendering="crispEdges" aria-hidden="true" className={className}>
      <rect x="2" y="0" width="4" height="1" fill="var(--foreground)" />
      <rect x="1" y="1" width="6" height="1" fill="var(--foreground)" />
      <rect x="0" y="2" width="8" height="8" fill="var(--foreground)" />
      <rect x="1" y="10" width="6" height="1" fill="var(--foreground)" />
      <rect x="2" y="11" width="4" height="1" fill="var(--foreground)" />
      <rect x="2" y="1" width="4" height="1" fill="var(--coin)" />
      <rect x="1" y="2" width="6" height="8" fill="var(--coin)" />
      <rect x="2" y="10" width="4" height="1" fill="var(--coin)" />
      <rect x="3" y="3" width="1" height="6" fill="var(--coin-light)" />
    </svg>
  );
}
