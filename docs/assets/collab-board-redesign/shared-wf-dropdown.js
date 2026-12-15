// 与任务看板页头 #wf 同构：.wf + .chip.wfchip + .wmenu（产线可抽成 packages/ui 组件）
(() => {
  "use strict";
  const chev = `<svg class="ic xs" aria-hidden="true"><use href="#i-chevron"/></svg>`;

  /** @param {{ id: string, chipId: string, valueId: string, menuId: string, prefix: string, value: string, menuHtml: string, align?: 'left'|'right', title?: string }} opts */
  window.wfDropdown = (opts) => {
    const align = opts.align === "right" ? "right" : "left";
    const title = opts.title ? ` title="${String(opts.title).replace(/"/g, "&quot;")}"` : "";
    return `<div class="wf wf-align-${align}" id="${opts.id}">
      <button class="chip wfchip" id="${opts.chipId}" type="button" data-hot aria-haspopup="listbox" aria-expanded="false" aria-controls="${opts.menuId}"${title}>
        ${opts.prefix}<b id="${opts.valueId}">${opts.value}</b>${chev}
      </button>
      <div class="wmenu" id="${opts.menuId}" role="listbox">${opts.menuHtml}</div>
    </div>`;
  };
})();