import "@multica/ui/i18n-types";

export type { OmacRequirementContext, RequirementQuestion } from "./model";
export { OmacBridgeClient, OmacBridgeError, reconnectDelayMs } from "./bridge-client";
export type {
  BridgeSocketStatus,
  BridgeSocketStatusListener,
  OmacBridge,
  OmacBridgeErrorKind,
} from "./bridge-client";
export { OmacConsolePage } from "./console-page";
export type { OmacConsolePageProps } from "./console-page";
export { useOmacBridgeState } from "./bridge-state";
export type { OmacBridgeStateHandle, OmacConnectionStatus } from "./bridge-state";
export { OmacWorkspace } from "./workspace";
export type { OmacLinkedRequirement, OmacWorkspaceProps, OmacWorkspaceView } from "./workspace";
