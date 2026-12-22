export interface ExcerptLine {
  label: string;
  content: string;
  question: boolean;
}

// Limit a single export to a canvas size supported by mobile browsers.
// Never silently truncate an answer or send its text to an image service.
const imageWidth = 960;
const maxHeight = 15000;
const lineHeight = 42;
const margin = 48;
const inset = 30;
const bodyFont = "28px system-ui, sans-serif";

export function wrapExcerpt(
  text: string, width: number, measure: (s: string) => number,
): string[] {
  const result: string[] = [];
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const addLine = (line: string) => {
    if ((result.length + 1) * lineHeight > maxHeight) throw new RangeError("Excerpt too long");
    result.push(line);
  };
  for (const paragraph of text.split(/\r\n?|\n/)) {
    let row = "";
    let previous = "";
    for (const { segment } of segments.segment(paragraph)) {
      if (row && measure(row + segment) > width) {
        // Keep a closing punctuation mark with the character before it.
        if (/^[。？！；，、：）】》」』]/u.test(segment) && row.length > previous.length &&
            measure(previous + segment) <= width) {
          addLine(row.slice(0, -previous.length));
          row = previous;
        } else {
          addLine(row);
          row = "";
        }
      }
      row += segment;
      previous = segment;
    }
    addLine(row);
  }
  return result;
}

export async function chatShareImage(title: string, messages: ExcerptLine[]) {
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Cannot render excerpt");
  ctx.font = bodyFont;
  const contentWidth = imageWidth - 2 * (margin + inset);
  let height = 156;
  const blocks = messages.map(({ label, question, content }) => {
    const lines = wrapExcerpt(content, contentWidth, (s) => ctx.measureText(s).width);
    const blockHeight = 96 + lines.length * lineHeight;
    height += blockHeight + 24;
    if (height > maxHeight) throw new RangeError("Excerpt too long");
    return { label, question, lines, blockHeight };
  });
  canvas.width = imageWidth;
  canvas.height = height;
  // Export with a fixed light palette, independent of the recipient's theme.
  ctx.fillStyle = "#f4f6fa";
  ctx.fillRect(0, 0, imageWidth, height);
  ctx.fillStyle = "#182337";
  ctx.font = "600 32px system-ui, sans-serif";
  ctx.fillText(title, margin, 74, imageWidth - 2 * margin);
  let y = 116;
  for (const block of blocks) {
    ctx.fillStyle = block.question ? "#e4edff" : "#ffffff";
    ctx.beginPath();
    ctx.roundRect(margin, y, imageWidth - 2 * margin, block.blockHeight, 24);
    ctx.fill();
    ctx.fillStyle = block.question ? "#254db0" : "#166555";
    ctx.font = "600 24px system-ui, sans-serif";
    ctx.fillText(block.label, margin + inset, y + 48, contentWidth);
    ctx.fillStyle = "#182337";
    ctx.font = bodyFont;
    for (const [index, line] of block.lines.entries()) {
      ctx.fillText(line, margin + inset, y + 96 + index * lineHeight);
    }
    y += block.blockHeight + 24;
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Cannot encode excerpt")), "image/png");
  });
}
