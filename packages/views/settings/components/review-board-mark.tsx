// The Review Board app icon: Review Board's own yellow note with the blue
// pushpin, taken from the official branding-logo asset served by
// https://www.reviewboard.org (static/rbsite/images/branding-logo@4x.png).
// The wordmark is cropped away; the icon's own transparent padding is kept.
//
// RBT connects to the internal Review Board site. The Composio logo endpoint
// has no artwork for the `rbt` slug and returns a grey placeholder grid, so
// the app card showed a stand-in instead of the product's mark.
import reviewBoardMark from "./review-board-mark.png";

function staticAssetSrc(asset: string | { src: string }): string {
  return typeof asset === "string" ? asset : asset.src;
}

export function ReviewBoardMark({ className }: { className?: string }) {
  return (
    <img
      src={staticAssetSrc(reviewBoardMark)}
      alt=""
      aria-hidden="true"
      data-testid="review-board-mark"
      className={className}
    />
  );
}
