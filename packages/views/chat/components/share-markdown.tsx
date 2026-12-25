import { memo } from "react";
import type { Root } from "mdast";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import { visit } from "unist-util-visit";
import { remarkRepairCjkStrongTrailingWhitespace } from "../../rich-content/cjk-emphasis";

// An answer can end a bold paragraph with a space before the closing **.
// Repair only the surrounding text nodes. Inline code stays literal.
function repairBoldParagraph() {
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);
    visit(tree, "paragraph", (node) => {
      const first = node.children[0];
      const last = node.children.at(-1);
      if (first?.type !== "text" || last?.type !== "text" ||
          !first.value.startsWith("**") || !last.value.endsWith(" **")) return;
      const raw = source.slice(node.position?.start.offset, node.position?.end.offset);
      if (!/^\*\*[^\s*][^*\n]* \*\*$/u.test(raw) || !/\p{Script=Han}/u.test(raw)) return;
      first.value = first.value.slice(2);
      last.value = last.value.slice(0, -2).trimEnd();
      node.children = [{ type: "strong", children: node.children }];
    });
  };
}

// A share can leave the original conversation. Keep chat typography and GFM
// without resolving private mentions, rendering HTML, or loading remote media.
const plugins: Options["remarkPlugins"] = [
  remarkBreaks,
  [remarkGfm, { singleTilde: false }],
  remarkCjkFriendly,
  remarkRepairCjkStrongTrailingWhitespace,
  repairBoldParagraph,
];

const elements = [
  "p", "br", "hr", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6",
  "em", "strong", "del", "code", "pre", "ol", "ul", "li", "input",
  "table", "thead", "tbody", "tr", "td", "th",
];

const components: Components = {
  input: ({ checked }) => <span>{checked ? "☑" : "☐"}</span>,
  table: ({ children }) => <div className="tableWrapper"><table>{children}</table></div>,
  pre: ({ children }) => <pre className="overflow-x-auto whitespace-pre-wrap wrap-anywhere">{children}</pre>,
};

export const ShareMarkdown = memo(function ShareMarkdown({ content }: { content: string }) {
  return (
    <div data-share-body="" className="rich-text-editor readonly rich-content-compact min-w-0 overflow-x-auto text-body wrap-anywhere">
      <Markdown
        skipHtml
        allowedElements={elements}
        unwrapDisallowed
        urlTransform={() => ""}
        remarkPlugins={plugins}
        components={components}
      >
        {content}
      </Markdown>
    </div>
  );
});
