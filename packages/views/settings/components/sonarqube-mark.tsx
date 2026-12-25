// The SonarQube app icon: SonarSource's own circular mark (dark purple body
// with the red sound-wave strokes), taken from the official app icon served
// at https://www.sonarsource.com/app-icon.png. The white background was made
// transparent so the mark sits on the card like the other brand marks.
//
// The Composio logo endpoint has no artwork for the `sonarqube` slug and
// returns a grey placeholder grid, so the app card showed a stand-in instead
// of SonarSource's icon.
import sonarqubeMark from "./sonarqube-mark.png";

function staticAssetSrc(asset: string | { src: string }): string {
  return typeof asset === "string" ? asset : asset.src;
}

export function SonarQubeMark({ className }: { className?: string }) {
  return (
    <img
      src={staticAssetSrc(sonarqubeMark)}
      alt=""
      aria-hidden="true"
      data-testid="sonarqube-mark"
      className={className}
    />
  );
}
