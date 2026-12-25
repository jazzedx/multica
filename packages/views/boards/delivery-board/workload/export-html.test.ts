/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import {
  buildElementExportHtml,
  buildStandaloneHtml,
  cloneForExport,
  collectDocumentStyles,
  exportHtmlFileName,
} from "./export-html";

describe("collectDocumentStyles", () => {
  it("concatenates readable rules and skips cross-origin sheets", () => {
    const readable = { cssRules: [{ cssText: ".a { color: red; }" }, { cssText: ".b { color: blue; }" }] };
    const blocked = {
      get cssRules(): CSSRuleList {
        throw new DOMException("blocked", "SecurityError");
      },
    };
    const doc = { styleSheets: [readable, blocked] } as unknown as Document;
    expect(collectDocumentStyles(doc)).toBe(".a { color: red; }\n.b { color: blue; }");
  });

  it("drops font faces and rules that would fetch missing files", () => {
    const readable = {
      cssRules: [
        { cssText: '@font-face { font-family: Inter; src: url("../media/inter.woff2") format("woff2"); }' },
        { cssText: '.hero { background-image: url("/images/frost/noise.webp"); }' },
        { cssText: '.keep { color: red; }' },
      ],
    };
    const doc = { styleSheets: [readable] } as unknown as Document;
    expect(collectDocumentStyles(doc)).toBe(".keep { color: red; }");
  });
});

describe("cloneForExport", () => {
  it("drops controls marked data-export-ignore and scripts", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <p>visible</p>
      <button data-export-ignore>export</button>
      <div data-export-ignore><span>control</span></div>
      <script>alert(1)</script>
    `;
    const clone = cloneForExport(root);
    expect(clone.querySelector("p")?.textContent).toBe("visible");
    expect(clone.textContent).not.toContain("export");
    expect(clone.textContent).not.toContain("control");
    expect(clone.querySelector("script")).toBeNull();
  });

  it("copies live input values so the export matches what is on screen", () => {
    const root = document.createElement("div");
    root.innerHTML = `<input type="date" value="2026-01-01" /><input type="checkbox" /><textarea></textarea>`;
    const date = root.querySelector("input[type=date]") as HTMLInputElement;
    date.value = "2026-03-09";
    const check = root.querySelector("input[type=checkbox]") as HTMLInputElement;
    check.checked = true;
    const area = root.querySelector("textarea") as HTMLTextAreaElement;
    area.value = "typed";
    const clone = cloneForExport(root);
    expect(clone.querySelector("input[type=date]")?.getAttribute("value")).toBe("2026-03-09");
    expect(clone.querySelector("input[type=checkbox]")?.hasAttribute("checked")).toBe(true);
    expect(clone.querySelector("textarea")?.textContent).toBe("typed");
    // The source tree is untouched.
    expect(root.querySelector("input[type=date]")?.getAttribute("value")).toBe("2026-01-01");
  });
});

describe("buildStandaloneHtml / buildElementExportHtml", () => {
  it("wraps the clone in one document with embedded styles and no remote refs", () => {
    const root = document.createElement("div");
    root.innerHTML = `<section class="board"><h2>项目交付</h2><button data-export-ignore>导出数据</button></section>`;
    root.querySelector("button")?.setAttribute("data-export-ignore", "");
    const html = buildElementExportHtml(root, "导出 <test>");
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain("<title>导出 &lt;test&gt;</title>");
    expect(html).toContain('<section class="board">');
    expect(html).toContain("<h2>项目交付</h2>");
    expect(html).not.toContain("导出数据");
    expect(html).not.toContain("<script");
    expect(html).toContain("<style>");
  });

  it("escapes attribute quotes and omits inline event handlers", () => {
    const html = buildStandaloneHtml({
      title: "t",
      css: ".x{}",
      bodyHtml: "<p>x</p>",
      htmlAttributes: { lang: "zh-Hans", "data-x": 'a"b' },
      bodyAttributes: { class: "dark", onclick: "alert(1)" },
    });
    expect(html).toContain('lang="zh-Hans"');
    expect(html).toContain('data-x="a&quot;b"');
    expect(html).toContain('class="dark"');
    expect(html).not.toContain("onclick");
  });

  it("unlocks scrolling on the exported html and body", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>x</p>";
    document.documentElement.className = "font-sans h-full theme-light";
    document.body.className = "h-full overflow-hidden";
    const html = buildElementExportHtml(root, "t");
    expect(html).not.toContain('class="h-full"');
    expect(html).not.toContain("overflow-hidden");
    expect(html).toContain("overflow: auto !important");
    document.documentElement.className = "";
    document.body.className = "";
  });
});

describe("exportHtmlFileName", () => {
  it("builds a safe html filename from its parts", () => {
    expect(exportHtmlFileName(["project-delivery", "全部 项目", "30天"])).toBe("project-delivery-全部-项目-30天.html");
    expect(exportHtmlFileName(["compare", "today", "a/b:c"])).toBe("compare-today-a-b-c.html");
  });
});
