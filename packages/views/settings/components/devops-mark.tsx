// The DevOps app icon: Poisson's (泊松软件) own mark, the blue/teal gradient
// "S" shape cropped from the logo served on the company website
// (https://www.poissonsoft.com/). Only the symbol is kept; the Chinese and
// Latin wordmark are dropped.
//
// The Composio logo endpoint has no artwork for the `devops` slug and returns
// a grey placeholder grid, so the app card showed a stand-in instead of the
// company's logo.
import devopsMark from "./devops-mark.png";

function staticAssetSrc(asset: string | { src: string }): string {
  return typeof asset === "string" ? asset : asset.src;
}

export function DevOpsMark({ className }: { className?: string }) {
  return (
    <img
      src={staticAssetSrc(devopsMark)}
      alt=""
      aria-hidden="true"
      data-testid="devops-mark"
      className={className}
    />
  );
}
