import { cn } from "@multica/ui/lib/utils";

type PatchLine = {
  text: string;
  oldLine: number | null;
  newLine: number | null;
  kind: "hunk" | "addition" | "deletion" | "context" | "header";
};

/** Line numbers come from unified diff hunks. Header and truncation markers carry no line number. */
export function numberPatch(patch: string): PatchLine[] {
  let oldLine = 0,
    newLine = 0,
    inHunk = false;
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((text) => {
    const line: PatchLine = {
      text,
      oldLine: null,
      newLine: null,
      kind: "header",
    };
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      line.kind = "hunk";
    } else if (inHunk && text.startsWith("+")) {
      line.newLine = newLine++;
      line.kind = "addition";
    } else if (inHunk && text.startsWith("-")) {
      line.oldLine = oldLine++;
      line.kind = "deletion";
    } else if (inHunk && text.startsWith(" ")) {
      line.oldLine = oldLine++;
      line.newLine = newLine++;
      line.kind = "context";
    }
    return line;
  });
}
const colors: Record<PatchLine["kind"], string> = {
  hunk: "bg-info/10 text-info",
  addition: "bg-success/10 text-success",
  deletion: "bg-destructive/10 text-destructive",
  header: "text-muted-foreground",
  context: "",
};
export function Patch({ patch, label }: { patch: string; label: string }) {
  return (
    <pre
      className="max-h-[65vh] overflow-auto py-2 text-caption leading-6"
      tabIndex={0}
      aria-label={label}
    >
      <code>
        {numberPatch(patch).map((line, i) => (
          <span
            key={i}
            className={cn("block min-w-max pr-4", colors[line.kind])}
          >
            <span
              aria-hidden="true"
              className="mr-2 inline-flex select-none border-r text-muted-foreground"
            >
              <span className="w-12 pr-2 text-right">{line.oldLine}</span>
              <span className="w-12 pr-2 text-right">{line.newLine}</span>
            </span>
            {line.text || " "}
          </span>
        ))}
      </code>
    </pre>
  );
}
