import "@multica/ui/i18n-types";

export type { OmacRequirementContext, RequirementQuestion } from "./model";
export { OmacBridgeClient } from "./bridge-client";
export type { OmacBridge } from "./bridge-client";
export { OmacConsolePage } from "./console-page";
export type { OmacConsolePageProps } from "./console-page";
export { useOmacBridgeState } from "./bridge-state";
export type { OmacBridgeStateHandle, OmacConnectionStatus } from "./bridge-state";
export { OmacWorkspace } from "./workspace";
export type { OmacLinkedRequirement, OmacWorkspaceProps, OmacWorkspaceView } from "./workspace";
