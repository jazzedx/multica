import reactConfig from "@multica/eslint-config/react";
import { ICON_LIBRARY_IMPORT_PATTERNS, REDUCED_MOTION_IMPORT } from "@multica/eslint-config/base";
import { NO_ROUND_CONTROLS } from "@multica/eslint-config/control-shape";
import { NO_FULL_PAGE_NAVIGATION } from "@multica/eslint-config/full-page-navigation";
import { NO_SYSTEM_ONLY_REDUCED_MOTION } from "@multica/eslint-config/reduced-motion";
import i18next from "eslint-plugin-i18next";

// Mirror the views package rules that apply to this package's UI code. The
// views-specific untranslated-attribute/toast guards stay in views; this
// package reuses the shared eslint-config primitives only.

// Package boundary: client state lives in packages/core; this package, like
// views, consumes stores but never defines them.
const STORE_FACTORY_MESSAGE =
  "packages/custom-requirements must not define stores. Define the store in packages/core and import it here.";
const STORE_FACTORY_IMPORTS = ["zustand", "zustand/vanilla"].map((name) => ({
  name,
  importNames: ["create", "createStore"],
  message: STORE_FACTORY_MESSAGE,
}));

export default [
  ...reactConfig,
  {
    files: ["**/*.tsx"],
    ignores: ["**/*.test.tsx", "test/**"],
    plugins: { i18next },
    rules: {
      "i18next/no-literal-string": ["error", { mode: "jsx-text-only" }],
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}", "test/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        NO_ROUND_CONTROLS,
        NO_FULL_PAGE_NAVIGATION,
        NO_SYSTEM_ONLY_REDUCED_MOTION,
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [...STORE_FACTORY_IMPORTS, REDUCED_MOTION_IMPORT],
          patterns: ICON_LIBRARY_IMPORT_PATTERNS,
        },
      ],
    },
  },
];
