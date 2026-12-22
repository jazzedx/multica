// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ShareMarkdown } from "./share-markdown";

afterEach(cleanup);

it("formats headings, CJK emphasis, lists, tables and code without navigation", () => {
  const content = [
    "**结论：先复核 `index.ts` 的代码。 **",
    "## 复核范围",
    "| 文件 | 结果 |",
    "| --- | --- |",
    "| `index.ts` | 正常 |",
    "",
    "1. 记录结果",
    "2. [复核](/somewhere)",
    "- [x] 完成",
    "",
    "```ts",
    "const x = 2",
    "```",
  ].join("\n");
  const { container } = render(<ShareMarkdown content={content} />);
  expect(screen.getByRole("heading")).toHaveTextContent("复核范围");
  expect(container.querySelector("strong")).toHaveTextContent("结论");
  expect(container.querySelector("strong code")).toHaveTextContent("index.ts");
  expect(screen.getByRole("table").querySelector("td code")).toHaveTextContent("index.ts");
  expect(container.querySelector("ol")).toHaveTextContent("复核");
  expect(container.querySelector("pre code")).toHaveTextContent("const x = 2");
  expect(container.querySelector("input, a")).toBeNull();
});

it("never mounts external resources, attachment previews or interactive markup", () => {
  const content = [
    "[Record](mention://issue/123) [Open](//example.test) ![image](/local.png)",
    "![attachment](/api/attachments/id/download) <https://example.test>",
    "<iframe src='/private'></iframe>",
    "<img src='/private'><script>alert(1)</script>",
    "<video poster='/private'></video>",
    "<style>body{display:none}</style>",
  ].join("\n\n");
  const { container } = render(<ShareMarkdown content={content} />);
  expect(container).toHaveTextContent("Record");
  expect(container.querySelector("[src], [href], [style], iframe, script, img, video, style")).toBeNull();
});
