// Shared components re-exported from @multica/ui (for example the Markdown
// renderer) import their own stylesheets; mirror packages/views/css.d.ts so
// tsc accepts those side-effect imports when it types the package sources.
declare module "*.css";
