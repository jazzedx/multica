// @vitest-environment node
import { describe, expect, it } from "vitest";
import { RESOURCES } from "./index";

// The Chinese glossary names a workspace 工作区 (zh-Hant 工作區). A second
// spelling on one page reads as a different concept.
const FORBIDDEN: Record<string, RegExp> = {
  "zh-Hans": /工作空间/,
  "zh-Hant": /工作空間/,
};

function leaves(obj: unknown, prefix: string, out: Array<[string, string]>) {
  if (typeof obj === "string") out.push([prefix, obj]);
  else if (obj && typeof obj === "object") {
    for (const [key, value] of Object.entries(obj)) leaves(value, prefix ? `${prefix}.${key}` : key, out);
  }
  return out;
}

describe("workspace term", () => {
  for (const [locale, pattern] of Object.entries(FORBIDDEN)) {
    it(`${locale} uses the glossary term for workspace`, () => {
      const bundle = RESOURCES[locale as keyof typeof RESOURCES];
      const offending = leaves(bundle, "", [])
        .filter(([, value]) => pattern.test(value))
        .map(([key]) => key);
      expect(offending).toEqual([]);
    });
  }
});
