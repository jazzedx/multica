// The SVG path in MasterGoMark below is copied verbatim from the `logo-default.svg`
// brand asset served on MasterGo's official website
// (https://mastergo.com/images/menu/logo-default.svg), which is MasterGo's own
// brand mark. Only the blue #3664EC icon path is kept; the wordmark paths are
// dropped.
//
// The MasterGo app icon: the blue angular "M" mark. The Composio logo endpoint
// has no artwork for the `mastergo` slug, so the catalog card would otherwise
// show a stand-in instead of the vendor's mark.
export function MasterGoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="-1 7.5 52 35"
      aria-hidden="true"
      data-testid="mastergo-mark"
      className={className}
      fill="#3664EC"
    >
      <path d="M46.432,41.503628125L42.0299,40.534628125C41.2753,40.368528125,40.6295,39.881928125,40.26,39.200928125000004L27.5941,15.860748125C27.2476,15.222258125,27.2477,14.450868125,27.5942,13.812418125L29.6862,9.958818125C30.7973,7.912165125,33.7246,7.912165125,34.8357,9.958818125L49.6348,37.220128125C50.8377,39.435828125,48.8874,42.044128125,46.432,41.503628125ZM3.56796,41.504028125C1.11261,42.044528125,-0.837662,39.436228125,0.365145,37.220528125L15.1643,9.959208125C16.2754,7.912551125,19.2027,7.912551125,20.3138,9.959208125L35.113,37.220528125C36.3157,39.436228125,34.3655,42.044528125,31.9101,41.504028125L22.5352,39.440428125C19.3753,38.744828125,16.1028,38.744828125,12.9429,39.440428125L3.56796,41.504028125Z" />
    </svg>
  );
}
