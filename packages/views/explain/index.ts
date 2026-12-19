// The registry names labels in the boards namespace, which packages/views/boards
// declares itself; pull that declaration in so packages importing this entry
// point (e.g. @multica/custom-overview) typecheck the registry too.
import type {} from "../boards/i18n";

export { PageIntro } from "./page-intro";
export { TeachingEmptyState, useWorkspaceAdmin } from "./teaching-empty-state";
export { boardViewFeature, overviewBoardFeature } from "./page-features";
