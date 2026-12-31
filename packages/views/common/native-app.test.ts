import { describe, expect, it } from "vitest";
import { AppsOverviewSchema } from "@multica/core/api/schemas";
import type { AppsOverview } from "@multica/core/types";
import { isCLIApp, nativeAppKind } from "./native-app";

const overview = (native_apps?: unknown) =>
  AppsOverviewSchema.parse({ catalog_mode: "all", native_apps }) as AppsOverview;

describe("native apps", () => {
  it("follow what the server connects itself", () => {
    expect(nativeAppKind("ones", overview(["ones"]))).toBe("site");
    expect(nativeAppKind("ones", overview([]))).toBeNull();
    expect(nativeAppKind("notion", overview(["notion"]))).toBeNull();
  });

  it("fall back to the slug when the server does not say", () => {
    for (const unknown of [undefined, overview(), overview("broken")]) {
      expect(nativeAppKind(" Feishu ", unknown)).toBe("lark");
      expect(nativeAppKind("gmail", unknown)).toBeNull();
    }
  });

  it("treat native personal apps (Lark, DingTalk, WeLink) as CLI/native, site apps separately", () => {
    const entry = (provider?: string) => ({ slug: "x", name: "x", curated: false, provider });
    expect(isCLIApp("dingtalk", entry("multica_native"), overview(["dingtalk"]))).toBe(true);
    expect(isCLIApp("welink", entry("multica_native"), overview(["welink"]))).toBe(true);
    expect(isCLIApp("ones", entry("multica_native"), overview(["ones"]))).toBe(false);
    expect(isCLIApp("feishu", entry(), overview([]))).toBe(false);
  });
});
