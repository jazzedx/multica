export interface ExcerptLine {
  label: string;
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

type ExcerptRow = { cells: string[]; font: string; table?: boolean };

// Read only inert text from the approved preview. Even on a narrow screen,
// include every cell, including columns outside the horizontal scroll area.
export function excerptRows(body: HTMLElement): ExcerptRow[] {
  const rows: ExcerptRow[] = [];
  for (const element of Array.from(body.children)) {
    const table = element.querySelector("table");
    if (table) {
      for (const row of Array.from(table.rows)) {
        const cells = Array.from(row.cells, (cell) => cell.innerText);
        const font = row.rowIndex === 0 ? "600 24px system-ui" : "24px system-ui";
        // At seven columns or more, a cell is too narrow for a short word.
        if (cells.length > 6) rows.push({ cells: [cells.join("  ·  ")], font });
        else rows.push({ cells, font, table: true });
      }
    } else if (element instanceof HTMLOListElement || element instanceof HTMLUListElement) {
      for (const [i, item] of Array.from(element.children).entries()) {
        const prefix = element instanceof HTMLOListElement ? (element.start + i) + ". " : "• ";
        if (item instanceof HTMLElement) rows.push({ cells: [prefix + item.innerText], font: bodyFont });
      }
    } else if (element instanceof HTMLElement) {
      let font = bodyFont;
      if (/^H[1-6]$/.test(element.tagName)) font = "600 32px system-ui";
      else if (element.tagName === "PRE") font = "24px monospace";
      else if (element.children.length === 1 && element.firstElementChild?.tagName === "STRONG" &&
          element.firstElementChild.textContent === element.textContent) font = "600 " + bodyFont;
      const text = element.innerText.trimEnd();
      if (text) rows.push({ cells: [text], font });
    }
  }
  return rows;
}

export async function chatShareImage(title: string, messages: ExcerptLine[], bodies: HTMLElement[]) {
  const excerpts = bodies.map(excerptRows);
  await document.fonts.ready;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Cannot render excerpt");
  const contentWidth = imageWidth - 2 * (margin + inset);
  let height = 156;
  const blocks = messages.map(({ label, question }, i) => {
    let blockHeight = 84;
    const rows = (excerpts[i] ?? []).map(({ cells, font, table }) => {
      ctx.font = font;
      const width = contentWidth / cells.length;
      const padding = table ? 12 : 0;
      const columns = cells.map((text) => wrapExcerpt(text, width - 2 * padding, (s) => ctx.measureText(s).width));
      const rowHeight = Math.max(...columns.map((lines) => lines.length)) * lineHeight + 16;
      blockHeight += rowHeight;
      if (height + blockHeight > maxHeight) throw new RangeError("Excerpt too long");
      return { columns, font, width, padding, rowHeight };
    });
    height += blockHeight + 24;
    if (height > maxHeight) throw new RangeError("Excerpt too long");
    return { label, question, rows, blockHeight };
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
    ctx.strokeStyle = "#bbc6d6";
    let top = y + 64;
    for (const row of block.rows) {
      ctx.font = row.font;
      for (const [column, lines] of row.columns.entries()) {
        const x = margin + inset + column * row.width;
        if (row.padding) ctx.strokeRect(x, top, row.width, row.rowHeight);
        for (const [index, line] of lines.entries()) {
          ctx.fillText(line, x + row.padding, top + 38 + index * lineHeight, row.width - row.padding * 2);
        }
      }
      top += row.rowHeight;
    }
    y += block.blockHeight + 24;
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Cannot encode excerpt")), "image/png");
  });
}
