/**
 * The Multica dispatch adapter and run-state projection (MULT-32).
 *
 * Stage 2 of the configurable flow, built on the contract in `../collab`. The
 * workbench creates one adapter over the workspace's API client and talks only
 * to that adapter — never to a handful of API calls of its own. The command,
 * result and fact types are the contract's; import them from `../collab`.
 */
export { createMulticaDispatchAdapter } from "./adapter";
export type { AdapterDispatchResult, CollabAdapterOptions, MulticaCollabAdapter } from "./adapter";
export { createCoreApiGateway } from "./core-gateway";
export { isDefiniteRefusal, isGatewayFailure } from "./gateway";
export type {
  DispatchAgentLike,
  DispatchCommentLike,
  DispatchIssueLike,
  DispatchMemberLike,
  DispatchSquadLike,
  GatewayFailure,
  MulticaDispatchGateway,
} from "./gateway";
export { collectRunFacts, latestRun, squadHandoffsOf } from "./facts";
export type { RunFactsInput, SquadHandoffFact } from "./facts";
export {
  acceptMarker,
  enterStepMarker,
  readRootMarkers,
  recordReturnMarker,
  resolveReturnMarker,
} from "./markers";
export type { RootCommentLike, RootMarkers } from "./markers";
