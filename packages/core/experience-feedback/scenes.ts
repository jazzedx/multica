export type FeedbackScene = {
  key: string;
  label: string;
};

/** Fallback when UI catalog is unavailable (SSR/tests). Prefer `useFeedbackSceneCatalog`. */
export function feedbackSceneLabel(sceneKey: string): string {
  return sceneKey.replace(/\./g, " · ").replace(/_/g, " ");
}