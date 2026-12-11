// `@multica/views/layout/page-header` pulls in the shared sidebar, which reads
// the `ui` namespace through react-i18next's selector form. That only
// typechecks when packages/ui's own augmentation is in the program, so this
// package loads it. No copy is rendered from it: the cockpit's own text is the
// Chinese constants in `copy.ts`.
import "@multica/ui/i18n-types";
