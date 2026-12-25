// The board route's entry point. Every request collects the requesting
// viewer's graph fresh; nothing is cached between requests or viewers.
export { collectViewerGraph } from "./collect";
