// The SVG path in NexusMark below is copied verbatim from the favicon SVG
// served on Sonatype's official website
// (https://www.sonatype.com/hubfs/1-2025_Website-Assets/logos/favicon-2025.svg),
// which is Sonatype's own brand mark: the blue hexagon outline #2D36EC.
//
// The Nexus app icon: Sonatype's hexagonal mark. The Composio logo endpoint
// has no artwork for the `nexus` slug and returns a grey placeholder grid, so
// the app card showed a stand-in instead of the vendor's icon.
export function NexusMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 100 100"
      aria-hidden="true"
      data-testid="nexus-mark"
      className={className}
      fill="#2D36EC"
    >
      <path d="M50.02,0L6.77,24.98v50.03l43.25,24.98,43.22-24.98V24.98L50.02,0ZM80.82,67.88l-30.84,17.85-30.84-17.85v-35.69l30.84-17.81,30.84,17.85v35.69h0v-.03Z" />
    </svg>
  );
}
