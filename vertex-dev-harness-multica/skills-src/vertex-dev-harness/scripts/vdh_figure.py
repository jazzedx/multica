# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "resvg-py>=0.2",
# ]
# ///
"""文档配图：用 Python 画出风格统一的 SVG，再渲染成 PNG 插入阶段总结。

画法与各类图的例子见 references/figures.md 与 assets/figures/。
一个脚本画一张图：脚本里直接使用 Fig 与下面的成图函数，不需要 import。
"""
import argparse
import re
import runpy
import shutil
import subprocess
import sys
from datetime import date, datetime
from html import escape
from pathlib import Path

FONT = "'Noto Sans CJK SC','Source Han Sans SC','Microsoft YaHei','PingFang SC','WenQuanYi Micro Hei',sans-serif"
CJK_FONTS = ("Noto Sans CJK", "Source Han Sans", "Microsoft YaHei", "PingFang", "WenQuanYi", "SimHei", "Heiti")
INK, MUTED, HEAD, LINE = "#2F3B4B", "#5B6B7F", "#1B2A41", "#4A5A70"

# 颜色名 -> (边框, 底色, 文字)。一种颜色只表示一类事物，含义写进图例。
PAL = {
    "blue":   ("#1F5AA6", "#EAF1FB", "#173E73"),
    "teal":   ("#0E7C86", "#E4F4F5", "#0B4F55"),
    "purple": ("#6A4C9C", "#F1ECF8", "#45306B"),
    "orange": ("#D9731F", "#FDF1E4", "#8A4510"),
    "green":  ("#2E8B57", "#E7F5EC", "#1D5E3A"),
    "red":    ("#C0392B", "#FCEBEA", "#86251B"),
    "yellow": ("#B8860B", "#FFF8E1", "#7A5A00"),
    "gray":   ("#56657A", "#F2F4F7", "#2F3B4B"),
    "light":  ("#3B7DD8", "#F3F8FF", "#1F4D8C"),
    "plain":  ("#9AA5B1", "#FFFFFF", "#3C4858"),
}
HANGING = "，。、；：）」』》！？,.;:)%"
TOKEN_RE = re.compile(r"[A-Za-z0-9_.\-/+#@]+|.", re.S)
FIGURES_DIR, IMAGES_DIR = "figures", "images"


def tw(s: str, size: float) -> float:
    """估算一行文字的宽度（像素）。"""
    return sum(size * (0.34 if ch == " " else 0.56 if ord(ch) < 128 else 1.0) for ch in s)


def fold(part: str, width: float, size: float) -> list[str]:
    out, cur = [], ""
    for token in TOKEN_RE.findall(part):
        if cur and tw(cur + token, size) > width and token not in HANGING:
            out.append(cur.rstrip())
            cur = token.lstrip()
        else:
            cur += token
    return out + [cur.rstrip()]


def wrap(s: str, width: float, size: float) -> list[str]:
    """按宽度折行：英文单词与数字不拆开，标点不放在行首，各行长度尽量接近（最后一行不会只剩一两个字）。"""
    out: list[str] = []
    for part in str(s).split("\n"):
        rows = fold(part, width, size)
        if len(rows) > 1:
            for step in range(10, 20):
                narrower = fold(part, width * step / 20, size)
                if len(narrower) == len(rows):
                    rows = narrower
                    break
        out += rows
    return out or [""]


def as_date(value) -> date:
    return value if isinstance(value, date) else datetime.strptime(str(value), "%Y-%m-%d").date()


def as_item(item) -> dict:
    return {"title": item} if isinstance(item, str) else dict(item)


class Fig:
    """一张图。坐标单位是像素，原点在左上角；渲染时放大两倍，文字清晰。"""

    created: list["Fig"] = []

    def __init__(self, w: int = 1500, h: int = 600, title: str | None = None, subtitle: str | None = None, bg: str = "#FFFFFF"):
        self.w, self.h, self.bg = w, h, bg
        self.el: list[str] = []
        self.markers: dict[str, str] = {}
        self.warnings: list[str] = []
        self.top = 24
        if title:
            self.text(w / 2, 30, title, 22, 700, HEAD)
            self.top = 64
        if subtitle:
            self.text(w / 2, 60, subtitle, 14, 400, MUTED)
            self.top = 92
        Fig.created.append(self)

    # ---------- 基本图形 ----------
    def raw(self, svg: str) -> None:
        self.el.append(svg)

    def text(self, x, y, s, size=15, weight=400, color=INK, anchor="middle") -> None:
        self.el.append(
            f'<text x="{x:.1f}" y="{y:.1f}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" '
            f'fill="{color}" text-anchor="{anchor}" dominant-baseline="central">{escape(str(s))}</text>'
        )

    def lines(self, cx, cy, lines, size=15, color=INK, gap=1.45, x_left=None) -> None:
        """以 (cx, cy) 为中心画多行文字；每行是字符串或 (文字, 字号, 粗细, 颜色)。x_left 给出时左对齐。"""
        norm = []
        for line in lines:
            if isinstance(line, str):
                norm.append((line, size, 400, color))
            else:
                t = list(line) + [None] * (4 - len(line))
                norm.append((t[0], t[1] or size, t[2] or 400, t[3] or color))
        y = cy - sum(n[1] * gap for n in norm) / 2
        for s, sz, wt, col in norm:
            self.text(cx if x_left is None else x_left, y + sz * gap / 2, s, sz, wt, col, "middle" if x_left is None else "start")
            y += sz * gap

    def rect(self, x, y, w, h, stroke="#1F5AA6", fill="#EAF1FB", rx=10, sw=1.6, dash=None, shadow=False, opacity=1) -> None:
        d = f' stroke-dasharray="{dash}"' if dash else ""
        f = ' filter="url(#sh)"' if shadow else ""
        self.el.append(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{rx}" fill="{fill}" stroke="{stroke}" '
            f'stroke-width="{sw}"{d}{f} fill-opacity="{opacity}"/>'
        )

    def body(self, w, lines, size=15, title=None, title_size=None, kind="blue", pad=14) -> list[tuple]:
        """方框里的文字：标题加粗，正文按方框宽度折行。"""
        rows = [(part, title_size or size + 1.5, 700, PAL[kind][2]) for part in wrap(title, w - 2 * pad, title_size or size + 1.5)] if title else []
        for line in [lines] if isinstance(lines, str) else lines:
            if isinstance(line, str):
                rows += [(part, size, 400, INK) for part in wrap(line, w - 2 * pad, size)]
            else:
                rows.append(tuple(line))
        return rows

    def need(self, w, lines=(), size=15, title=None, title_size=None, pad=14, vpad=12) -> float:
        """放下这些文字需要的方框高度。"""
        return sum(row[1] * 1.45 for row in self.body(w, lines, size, title, title_size, "blue", pad)) + 2 * vpad

    def box(self, x, y, w, h, lines=(), kind="blue", size=15, title=None, title_size=None, rx=10, dash=None,
            shadow=True, align="center", pad=14, badge=None, fill=None, sw=1.6) -> None:
        """圆角方框：title 加粗一行，lines 是正文（自动折行）。badge 是左上角的小标签。"""
        stroke, soft, _ = PAL[kind]
        self.rect(x, y, w, h, stroke, fill or soft, rx, sw, dash, shadow)
        rows = self.body(w, lines, size, title, title_size, kind, pad)
        if sum(row[1] * 1.45 for row in rows) > h - 4:
            self.warnings.append(f"方框「{title or (rows[0][0] if rows else '')}」里的文字比方框高，加大高度或精简文字")
        if any(tw(row[0], row[1]) > w - 4 for row in rows):
            self.warnings.append(f"方框「{title or rows[0][0]}」里有一行文字比方框宽，加大宽度或精简文字")
        if align == "center":
            self.lines(x + w / 2, y + h / 2, rows, size)
        else:
            self.lines(None, y + h / 2, rows, size, x_left=x + pad)
        if badge:
            self.badge(x + 14, y - 11, badge, kind)

    def badge(self, x, y, s, kind="blue", size=13) -> float:
        w = tw(s, size) + 18
        self.el.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="22" rx="11" fill="{PAL[kind][0]}"/>')
        self.text(x + w / 2, y + 11, s, size, 700, "#FFFFFF")
        return w

    def circle_num(self, cx, cy, n, kind="blue", r=13) -> None:
        self.el.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r}" fill="{PAL[kind][0]}"/>')
        self.text(cx, cy, str(n), 14, 700, "#FFFFFF")

    def band(self, x, y, w, h, title, kind="blue", size=17) -> None:
        """一层或一个区域：虚线浅色底，标题在左上角。"""
        stroke, soft, ink = PAL[kind]
        self.rect(x, y, w, h, stroke, soft, 16, 1.6, "6 4", False, 0.55)
        self.text(x + 16, y + 21, title, size, 700, ink, "start")

    def group(self, x, y, w, h, title, kind="blue", size=15) -> None:
        """实线分组框，标题是左上角的色块。"""
        stroke = PAL[kind][0]
        self.rect(x, y, w, h, stroke, "#FFFFFF", 14, 1.8)
        tw_ = tw(title, size) + 26
        self.el.append(f'<path d="M{x:.1f},{y + 30:.1f} v-16 a14,14 0 0 1 14,-14 h{tw_ - 14:.1f} v30 z" fill="{stroke}"/>')
        self.text(x + tw_ / 2, y + 15, title, size, 700, "#FFFFFF")

    def diamond(self, cx, cy, w, h, lines, kind="yellow", size=14) -> None:
        stroke, soft, ink = PAL[kind]
        pts = f"{cx},{cy - h / 2} {cx + w / 2},{cy} {cx},{cy + h / 2} {cx - w / 2},{cy}"
        self.el.append(f'<polygon points="{pts}" fill="{soft}" stroke="{stroke}" stroke-width="1.8" filter="url(#sh)"/>')
        rows = [part for line in ([lines] if isinstance(lines, str) else lines) for part in wrap(line, w * 0.62, size)]
        self.lines(cx, cy, [(row, size, 600, ink) for row in rows], size)

    def label(self, x, y, s, size=13, color=LINE, bg="#FFFFFF") -> None:
        """带白底的说明文字，压在线上也看得清。"""
        parts = str(s).split("\n")
        w = max(tw(p, size) for p in parts) + 12
        h = len(parts) * size * 1.45 + 6
        self.el.append(f'<rect x="{x - w / 2:.1f}" y="{y - h / 2:.1f}" width="{w:.1f}" height="{h:.1f}" rx="5" fill="{bg}" fill-opacity="0.95"/>')
        self.lines(x, y, [(p, size, 500, color) for p in parts], size)

    def arrow(self, pts, color=LINE, sw=2, dash=None, label=None, lpos=0.5, lsize=13, both=False, loff=(0, 0), head=True) -> None:
        """沿折线 pts 画箭头；label 写在线上 lpos（0 到 1）的位置，loff 是偏移。"""
        mid = "m" + color.strip("#")
        self.markers.setdefault(mid, (
            f'<marker id="{mid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" '
            f'orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="{color}"/></marker>'
        ))
        d = "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts)
        attrs = (f' stroke-dasharray="{dash}"' if dash else "") + (f' marker-end="url(#{mid})"' if head else "") + (f' marker-start="url(#{mid})"' if both else "")
        self.el.append(f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{sw}"{attrs} stroke-linejoin="round"/>')
        if label:
            segs = [(a, b, ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) ** 0.5) for a, b in zip(pts, pts[1:])]
            target, acc = sum(seg[2] for seg in segs) * lpos, 0.0
            lx, ly = pts[0]
            for a, b, length in segs:
                if acc + length >= target:
                    t = (target - acc) / length if length else 0
                    lx, ly = a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
                    break
                acc += length
            self.label(lx + loff[0], ly + loff[1], label, lsize, color)

    def legend(self, x, y, items, size=13) -> None:
        """图例：items 是 (颜色名, 说明) 或 (("line", 颜色, 虚线), 说明)。"""
        cx = x
        for it, s in items:
            if isinstance(it, tuple):
                _, col, dash = it
                da = f' stroke-dasharray="{dash}"' if dash else ""
                self.el.append(f'<line x1="{cx}" y1="{y}" x2="{cx + 30}" y2="{y}" stroke="{col}" stroke-width="2.2"{da}/>')
                cx += 38
            else:
                stroke, soft, _ = PAL[it]
                self.el.append(f'<rect x="{cx}" y="{y - 8}" width="22" height="16" rx="4" fill="{soft}" stroke="{stroke}" stroke-width="1.5"/>')
                cx += 30
            self.text(cx, y, s, size, 400, "#3C4858", "start")
            cx += tw(s, size) + 26

    # ---------- 输出 ----------
    def svg(self) -> str:
        defs = (
            '<defs><filter id="sh" x="-5%" y="-5%" width="115%" height="125%">'
            '<feDropShadow dx="0" dy="1.5" stdDeviation="1.8" flood-color="#1B2A41" flood-opacity="0.14"/></filter>'
            + "".join(self.markers.values()) + "</defs>"
        )
        return (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.w:.0f}" height="{self.h:.0f}" viewBox="0 0 {self.w:.0f} {self.h:.0f}">'
            f'<rect width="100%" height="100%" fill="{self.bg}"/>{defs}{"".join(self.el)}</svg>'
        )

    def save(self, path, zoom: float = 2) -> Path:
        """保存为 .svg 或 .png（由扩展名决定）。"""
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.suffix.lower() == ".svg":
            path.write_text(self.svg(), encoding="utf-8")
        else:
            import resvg_py
            path.write_bytes(bytes(resvg_py.svg_to_bytes(svg_string=self.svg(), zoom=zoom)))
        return path


# ---------- 成图函数：给内容，自动排版 ----------

def layers(title, bands, subtitle=None, width=1500, per_row=5, legend=None) -> Fig:
    """分层架构图。bands 自上而下，每层是 {"name", "kind", "items", "down", "per_row"}：
    items 的每项是标题字符串，或 {"title", "lines", "kind", "badge", "dash"}；down 是本层与下一层之间连线上的说明。"""
    f = Fig(width, 100, title, subtitle)
    m, y = 30, f.top
    for index, band in enumerate(bands):
        kind = band.get("kind", "blue")
        items = [as_item(item) for item in band.get("items", [])]
        step = band.get("per_row", per_row)
        inner = width - 2 * m - 40
        placed, cy = [], y + 46
        for start in range(0, len(items), step):
            row = items[start:start + step]
            bw = (inner - 16 * (len(row) - 1)) / len(row)
            bh = max(max(f.need(bw, it.get("lines", ()), 14, it.get("title"), 15.5) for it in row), 56)
            placed += [(m + 20 + i * (bw + 16), cy, bw, bh, it) for i, it in enumerate(row)]
            cy += bh + 16
        f.band(m, y, width - 2 * m, cy - y + 4, band["name"], kind)
        for x, by, bw, bh, it in placed:
            f.box(x, by, bw, bh, it.get("lines", ()), it.get("kind", kind), 14, it.get("title"), 15.5, dash=it.get("dash"), badge=it.get("badge"))
        y = cy + 4
        if index < len(bands) - 1:
            if band.get("down") is not None:
                f.arrow([(width / 2, y + 5), (width / 2, y + 45)], PAL[kind][0], both=True, label=band["down"] or None)
                y += 50
            else:
                y += 18
    if legend:
        f.legend(m + 10, y + 24, legend)
        y += 40
    f.h = y + 14
    return f


def columns(title, cols, subtitle=None, root=None, footer=None, width=1500) -> Fig:
    """分栏图：能力全景图（给 root）、能力边界图（能做、有条件能做、不能做）。
    cols 的每栏是 (栏名, 颜色名, [条目, ...])；footer 是底部虚线框里的一句话，例如本期不做的内容。"""
    f = Fig(width, 100, title, subtitle)
    m, gap, y = 30, 14, f.top
    cw = (width - 2 * m - gap * (len(cols) - 1)) / len(cols)
    if root:
        rw = max(tw(root, 18) + 60, 320)
        f.box(width / 2 - rw / 2, y, rw, 58, kind="blue", title=root, title_size=18)
        for i in range(len(cols)):
            cx = m + i * (cw + gap) + cw / 2
            f.arrow([(width / 2, y + 60), (width / 2, y + 84), (cx, y + 84), (cx, y + 104)], "#8896A8", 1.6)
        y += 106
    card = max(max((f.need(cw - 32, item, 14, pad=12) for _, _, items in cols for item in items), default=52), 52)
    rows = max(len(items) for _, _, items in cols)
    panel = 64 + rows * (card + 12) + 6
    for i, (name, kind, items) in enumerate(cols):
        x = m + i * (cw + gap)
        stroke, soft, _ = PAL[kind]
        f.rect(x, y, cw, panel, stroke, soft, 14, 1.8, shadow=True)
        f.raw(f'<path d="M{x:.1f},{y + 48:.1f} v-34 a14,14 0 0 1 14,-14 h{cw - 28:.1f} a14,14 0 0 1 14,14 v34 z" fill="{stroke}"/>')
        f.text(x + cw / 2, y + 24, name, 18, 700, "#FFFFFF")
        for j, item in enumerate(items):
            f.box(x + 16, y + 64 + j * (card + 12), cw - 32, card, item, kind, 14, rx=9, shadow=False, fill="#FFFFFF", sw=1.2, pad=12)
    y += panel + 18
    if footer:
        rows_ = wrap(footer, width - 2 * m - 40, 14)
        fh = len(rows_) * 14 * 1.45 + 24
        f.rect(m, y, width - 2 * m, fh, "#9AA5B1", "#FAFBFC", 12, 1.6, "7 5")
        f.lines(None, y + fh / 2, [(row, 14, 400, MUTED) for row in rows_], 14, x_left=m + 20)
        y += fh + 18
    f.h = y
    return f


def chain(title, steps, subtitle=None, per_row=5, width=1500, numbered=False, note=None) -> Fig:
    """步骤链：流程图、原理图（输入 → 处理 → 输出）。steps 的每步是标题字符串，或 {"title", "lines", "kind", "badge"}。"""
    f = Fig(width, 100, title, subtitle)
    m, gap, y = 40, 44, f.top + 12
    steps = [as_item(step) for step in steps]
    per_row = min(per_row, len(steps))
    bw = (width - 2 * m - gap * (per_row - 1)) / per_row
    previous = None
    for start in range(0, len(steps), per_row):
        row = steps[start:start + per_row]
        bh = max(max(f.need(bw, it.get("lines", ()), 14, it.get("title"), 16) for it in row), 70)
        for i, it in enumerate(row):
            x = m + i * (bw + gap)
            kind = it.get("kind", "blue")
            if i:
                f.arrow([(x - gap + 5, y + bh / 2), (x - 5, y + bh / 2)], LINE, label=it.get("via"), loff=(0, -14))
            elif previous:
                px, py = previous
                f.arrow([(px, py + 4), (px, y - 20), (x + bw / 2, y - 20), (x + bw / 2, y - 5)], LINE)
            f.box(x, y, bw, bh, it.get("lines", ()), kind, 14, it.get("title"), 16, badge=it.get("badge"))
            if numbered:
                f.circle_num(x + bw - 4, y + 2, start + i + 1, kind)
            previous = (x + bw / 2, y + bh)
        y += bh + 46
    y -= 26
    if note:
        rows = wrap(note, width - 2 * m - 40, 14)
        nh = len(rows) * 14 * 1.45 + 22
        f.box(m, y, width - 2 * m, nh, rows, "gray", 14, shadow=False, align="left")
        y += nh + 16
    f.h = y + 6
    return f


def sequence(title, participants, messages, subtitle=None, phases=None, width=1500) -> Fig:
    """时序图。participants 是 [(名称, 颜色名), ...]；messages 是 [(发出方序号, 接收方序号, 说明, "s" 实线请求 或 "d" 虚线返回), ...]，
    序号从 0 开始，发出方与接收方相同表示自己处理；phases 是 [(起始消息号, 结束消息号, 阶段名, 颜色名), ...]，消息号从 1 开始。"""
    f = Fig(width, 100, title, subtitle)
    left, right, count = (150 if phases else 40), width - 40, len(participants)
    pw = min(220, (right - left) / count - 24)
    xs = [left + pw / 2 + i * (right - left - pw) / max(count - 1, 1) for i in range(count)]
    top = f.top + 8
    texts, heights = [], []
    for i, (a, b, text, *_) in enumerate(messages):
        room = max(abs(xs[b] - xs[a]) - 30, 300) if a != b else 340
        rows = wrap(f"{i + 1}. {text}", room, 13)
        texts.append("\n".join(rows))
        heights.append(34 + len(rows) * 19)
    ys, y = [], top + 52 + 30
    for hgt in heights:
        ys.append(y + hgt - 14)
        y += hgt
    bottom = y + 20
    for start, end, name, kind in phases or []:
        y0, y1 = ys[start - 1] - heights[start - 1] + 18, ys[end - 1] + 20
        f.raw(f'<rect x="20" y="{y0:.1f}" width="{width - 40}" height="{y1 - y0:.1f}" fill="{PAL[kind][1]}" opacity="0.6" rx="8"/>')
        f.lines(34 + 40, (y0 + y1) / 2, [(row, 14, 700, PAL[kind][2]) for row in wrap(name, 84, 14)], 14)
    for (name, kind), x in zip(participants, xs):
        f.box(x - pw / 2, top, pw, 52, kind=kind, title=name, title_size=15.5)
        f.raw(f'<line x1="{x:.1f}" y1="{top + 52}" x2="{x:.1f}" y2="{bottom:.1f}" stroke="{PAL[kind][0]}" stroke-width="1.6" stroke-dasharray="6 5"/>')
    for (a, b, _, *style), text, yy in zip(messages, texts, ys):
        dashed = bool(style) and style[0] == "d"
        rows = text.count("\n") + 1
        if a == b:
            f.arrow([(xs[a], yy - 12), (xs[a] + 56, yy - 12), (xs[a] + 56, yy + 8), (xs[a] + 4, yy + 8)], "#1F5AA6", 1.8)
            f.label(xs[a] + 68 + max(tw(p, 13) for p in text.split("\n")) / 2 + 6, yy - 2, text, 13, "#173E73", "#EAF1FB")
            continue
        sign = 1 if xs[b] > xs[a] else -1
        f.arrow([(xs[a] + sign * 4, yy), (xs[b] - sign * 4, yy)], MUTED if dashed else "#1F5AA6", 1.8, "6 4" if dashed else None)
        f.label((xs[a] + xs[b]) / 2, yy - 8 - rows * 9.5, text, 13, INK)
    f.h = bottom + 16
    return f


def edge(cx, cy, w, h, tx, ty) -> tuple[float, float]:
    """从方框中心指向 (tx, ty) 的射线与方框边界的交点。"""
    dx, dy = tx - cx, ty - cy
    scale = min(w / 2 / abs(dx) if dx else 1e9, h / 2 / abs(dy) if dy else 1e9)
    return cx + dx * scale, cy + dy * scale


def grid(title, nodes, links, subtitle=None, lanes=None, width=1500, row_h=118, node_w=None, node_h=66, legend=None) -> Fig:
    """网格图：流程图、泳道图、状态流转图。节点放在 (col, row) 网格上，连线自动走直线或折线。
    nodes 的每项是 {"id", "col", "row", "text", "kind", "shape"}，shape 取 box（默认）、round（状态）、diamond（判断）、start、end；
    links 的每项是 (起点 id, 终点 id, 说明, 样式)：样式里写 dash 为虚线，默认先横后竖，写 vh 为先竖后横，写 direct 为走斜线，写 up 或 down 为从上方或下方绕行，写颜色名则用该颜色；
    lanes 是 [(泳道名, 颜色名, 占几行), ...]，自上而下。"""
    f = Fig(width, 100, title, subtitle)
    left = 150 if lanes else 30
    ncols = max(node["col"] for node in nodes) + 1
    nrows = max(max(node["row"] for node in nodes) + 1, sum(lane[2] for lane in lanes or []))
    cw = (width - left - 30) / ncols
    nw = node_w or min(cw - 84, 230)
    top = f.top + 6
    row = 0
    for name, kind, count in lanes or []:
        f.rect(20, top + row * row_h + 3, width - 40, count * row_h - 6, PAL[kind][0], PAL[kind][1], 12, 1.4, "6 4", False, 0.5)
        f.lines(20 + 62, top + (row + count / 2) * row_h, [(part, 15, 700, PAL[kind][2]) for part in wrap(name, 100, 15)], 15)
        row += count
    pos = {}
    for node in nodes:
        shape = node.get("shape", "box")
        cx, cy = left + cw * (node["col"] + 0.5), top + row_h * (node["row"] + 0.5)
        w, h = (30, 30) if shape in ("start", "end") else (nw, node_h + 22) if shape == "diamond" else (nw, node_h)
        pos[node["id"]] = (cx, cy, w, h, node)
    for link in links:
        a, b, label, style = (list(link) + [None, ""])[:4]
        style = style or ""
        (ax, ay, aw, ah, _), (bx, by, bw, bh, _) = pos[a], pos[b]
        color = next((PAL[name][0] for name in PAL if name in style.split()), LINE)
        dash = "6 4" if "dash" in style else None
        if label and abs(ay - by) < 1 and "up" not in style and "down" not in style:
            label = "\n".join(wrap(label, max(abs(bx - ax) - (aw + bw) / 2 - 16, 60), 13))
        loff = (0, -(label.count("\n") + 1) * 9.5 - 6) if label else (0, 0)
        if "direct" in style:
            pts = [edge(ax, ay, aw, ah, bx, by), edge(bx, by, bw + 6, bh + 6, ax, ay)]
            loff = (tw(label or "", 13) / 2 + 16, 0)
        elif "up" in style or "down" in style:
            sign = -1 if "up" in style else 1
            lift = min(ay, by) - max(ah, bh) / 2 - 20 if sign < 0 else max(ay, by) + max(ah, bh) / 2 + 20
            pts = [(ax, ay + sign * ah / 2), (ax, lift), (bx, lift), (bx, by + sign * (bh / 2 + 3))]
            loff = (0, 0)
        elif abs(ay - by) < 1:
            sign = 1 if bx > ax else -1
            pts = [(ax + sign * aw / 2, ay), (bx - sign * (bw / 2 + 3), by)]
        elif abs(ax - bx) < 1:
            sign = 1 if by > ay else -1
            pts = [(ax, ay + sign * ah / 2), (bx, by - sign * (bh / 2 + 3))]
            loff = (tw(label or "", 13) / 2 + 12, 0)
        elif "vh" in style:
            sv, sh = (1 if by > ay else -1), (1 if bx > ax else -1)
            pts = [(ax, ay + sv * ah / 2), (ax, by), (bx - sh * (bw / 2 + 3), by)]
        else:
            sv, sh = (1 if by > ay else -1), (1 if bx > ax else -1)
            pts = [(ax + sh * aw / 2, ay), (bx, ay), (bx, by - sv * (bh / 2 + 3))]
        f.arrow(pts, color, 2, dash, label, loff=loff)
    for cx, cy, w, h, node in pos.values():
        shape, kind = node.get("shape", "box"), node.get("kind", "blue")
        text = node.get("text", "")
        rows = [text] if isinstance(text, str) else list(text)
        if shape == "start":
            f.raw(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="11" fill="{INK}"/>')
        elif shape == "end":
            f.raw(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="13" fill="#FFFFFF" stroke="{INK}" stroke-width="2"/><circle cx="{cx:.1f}" cy="{cy:.1f}" r="7.5" fill="{INK}"/>')
        elif shape == "diamond":
            f.diamond(cx, cy, w, h, rows, kind)
        else:
            f.box(cx - w / 2, cy - h / 2, w, h, rows[1:], kind, 13, rows[0] if rows else None, 15, rx=h / 2 if shape == "round" else 10)
    y = top + nrows * row_h
    if legend:
        f.legend(40, y + 22, legend)
        y += 40
    f.h = y + 12
    return f


def gantt(title, rows, subtitle=None, milestones=None, width=1500, note=None) -> Fig:
    """计划图。rows 是 [(名称, 开始日期, 结束日期, 颜色名, 说明), ...]，日期写 "YYYY-MM-DD"；milestones 是 [(日期, 名称), ...]。"""
    f = Fig(width, 100, title, subtitle)
    rows = [(name, as_date(a), as_date(b), kind, desc) for name, a, b, kind, desc in rows]
    marks = [(as_date(d), label) for d, label in milestones or []]
    first = min([a for _, a, *_ in rows] + [d for d, _ in marks]).replace(day=1)
    last = max([b for _, _, b, *_ in rows] + [d for d, _ in marks])
    last = date(last.year + last.month // 12, last.month % 12 + 1, 1)
    x0, x1 = max(tw(name, 14.5) for name, *_ in rows) + 50, width - 40
    top = f.top + 6
    body = top + 34 + len(rows) * 62

    def at(day: date) -> float:
        return x0 + (day - first).days / (last - first).days * (x1 - x0)

    month = first
    while month < last:
        f.raw(f'<line x1="{at(month):.1f}" y1="{top}" x2="{at(month):.1f}" y2="{body}" stroke="#E1E6EE" stroke-width="1"/>')
        f.text(at(month) + 5, top + 10, f"{month.year % 100:02d} 年 {month.month} 月", 13, 600, MUTED, "start")
        month = date(month.year + month.month // 12, month.month % 12 + 1, 1)
    for i, (name, a, b, kind, desc) in enumerate(rows):
        y = top + 36 + i * 62
        stroke = PAL[kind][0]
        f.text(x0 - 14, y + 18, name, 14.5, 700, HEAD, "end")
        f.rect(at(a), y, max(at(b) - at(a), 6), 36, stroke, stroke, 7, 0, shadow=True)
        span = f"{a.month}.{a.day} ～ {b.month}.{b.day}"
        inside = at(b) - at(a) > tw(span, 12.5) + 14
        if inside:
            f.text(at(a) + 8, y + 18, span, 12.5, 700, "#FFFFFF", "start")
        text = desc if inside else f"{span}　{desc}"
        after = x1 - at(b) > tw(text, 13) + 14
        f.text(at(b) + 10 if after else at(a) - 10, y + 18, text, 13, 400, "#3C4858", "start" if after else "end")
    y = body
    if marks:
        f.text(x0 - 14, y + 16, "里程碑", 14.5, 700, HEAD, "end")
        for day, label in marks:
            x = at(day)
            f.raw(f'<polygon points="{x:.1f},{y + 4} {x + 9:.1f},{y + 16} {x:.1f},{y + 28} {x - 9:.1f},{y + 16}" fill="#C0392B"/>')
            f.text(x, y + 44, label, 13, 700, "#86251B")
            f.text(x, y + 62, f"{day.month}.{day.day}", 12.5, 600, "#86251B")
        y += 78
    if note:
        lines_ = wrap(note, width - 2 * 40 - 40, 13)
        nh = len(lines_) * 13 * 1.45 + 20
        f.box(40, y + 6, width - 80, nh, lines_, "yellow", 13, shadow=False)
        y += nh + 12
    f.h = y + 14
    return f


def bars(title, items, subtitle=None, unit="", width=1500, note=None) -> Fig:
    """横向柱状图：现状数据、对比数据。items 是 [(名称, 数值), ...] 或 [(名称, 数值, 颜色名), ...]。"""
    f = Fig(width, 100, title, subtitle)
    items = [(list(item) + ["blue"])[:3] for item in items]
    x0 = max(tw(name, 14.5) for name, *_ in items) + 60
    full = width - x0 - 150
    biggest = max(value for _, value, _ in items) or 1
    y = f.top + 10
    for name, value, kind in items:
        stroke, soft, _ = PAL[kind]
        f.text(x0 - 14, y + 19, name, 14.5, 600, HEAD, "end")
        f.rect(x0, y, full, 38, "#E1E6EE", "#F7F9FB", 6, 1)
        f.rect(x0, y, max(full * value / biggest, 4), 38, stroke, stroke, 6, 0, shadow=True)
        f.text(x0 + max(full * value / biggest, 4) + 12, y + 19, f"{value:g}{unit}", 15, 700, PAL[kind][2], "start")
        y += 56
    if note:
        rows = wrap(note, width - 120, 13.5)
        f.lines(None, y + len(rows) * 10 + 4, [(row, 13.5, 400, MUTED) for row in rows], 13.5, x_left=60)
        y += len(rows) * 20 + 12
    f.h = y + 12
    return f


def budget(title, segments, subtitle=None, unit="秒", width=1500, reference=None, notes=()) -> Fig:
    """预算分解条：一条总量按阶段切开，例如耗时预算。segments 是 [(名称, 数值, 颜色名), ...]；reference 是 (说明, 数值)，画成虚线对照条。"""
    f = Fig(width, 100, title, subtitle)
    total = sum(value for _, value, _ in segments)
    scale = (width - 230) / max(total, reference[1] if reference else 0)
    x, y = 110, f.top + 14
    f.text(96, y + 36, "预算", 14, 700, HEAD, "end")
    for name, value, kind in segments:
        stroke, soft, ink = PAL[kind]
        w = value * scale
        f.rect(x, y, w, 72, stroke, soft, 6, 1.6)
        fits = tw(name, 15) < w - 8
        f.text(x + w / 2, y + 25 if fits else y - 14, name, 15 if fits else 13, 700, ink)
        f.text(x + w / 2, y + 49 if fits else y + 36, f"{value:g} {unit}", 14 if fits else 12.5, 500, INK)
        x += w
    f.text(x + 10, y + 36, f"合计 {total:g} {unit}", 13.5, 700, HEAD, "start")
    y += 90
    if reference:
        f.text(96, y + 22, "对照", 14, 700, HEAD, "end")
        f.rect(110, y, reference[1] * scale, 44, "#9AA5B1", "#F2F4F7", 6, 1.4, "6 4")
        f.text(110 + 12, y + 22, f"{reference[0]}：{reference[1]:g} {unit}", 13.5, 500, INK, "start")
        y += 62
    rows = [part for note in notes for part in wrap(note, width - 270, 13.5)]
    if rows:
        nh = len(rows) * 13.5 * 1.45 + 22
        f.box(110, y, width - 230, nh, rows, "gray", 13.5, shadow=False, align="left")
        y += nh + 8
    f.h = y + 14
    return f


def tiers(title, levels, subtitle=None, width=1500) -> Fig:
    """分层递进图：泛化分层图（开箱即用 → 配置后可用 → 需要定制 → 暂不支持）。levels 是 [(层名, 颜色名, 说明), ...]。"""
    f = Fig(width, 100, title, subtitle)
    y = f.top + 8
    for i, (name, kind, text) in enumerate(levels):
        stroke, soft, ink = PAL[kind]
        inset = 40 + i * 70
        w = width - 2 * inset
        rows = wrap(text, w - 300, 14.5)
        h = max(len(rows) * 14.5 * 1.45 + 26, 62)
        f.rect(inset, y, w, h, stroke, soft, 12, 1.6, shadow=True)
        f.raw(f'<path d="M{inset + 230},{y:.1f} h-216 a14,12 0 0 0 -14,12 v{h - 24:.1f} a14,12 0 0 0 14,12 h216 z" fill="{stroke}"/>')
        f.text(inset + 115, y + h / 2, name, 16.5, 700, "#FFFFFF")
        f.lines(None, y + h / 2, [(row, 14.5, 400, INK) for row in rows], 14.5, x_left=inset + 254)
        y += h
        if i < len(levels) - 1:
            f.arrow([(width / 2, y + 4), (width / 2, y + 24)], "#8896A8", 1.8)
            y += 28
    f.h = y + 22
    return f


def tree(title, root, subtitle=None, width=1500, kinds=("blue", "teal", "plain")) -> Fig:
    """树状图：功能结构图、指标拆解图。root 是 (名称, [子节点, ...])，子节点是名称字符串或同样的 (名称, [...])，最多三到四层。
    节点名以「~」开头表示本期不做，画成灰色虚线框。"""
    f = Fig(width, 100, title, subtitle)

    def norm(node, depth=0):
        name, children = (node, []) if isinstance(node, str) else node
        return {"name": name.lstrip("~"), "off": name.startswith("~"), "depth": depth, "children": [norm(child, depth + 1) for child in children]}

    top_node = norm(root)

    def deepest(node):
        return max([node["depth"]] + [deepest(child) for child in node["children"]])

    depth = deepest(top_node)
    m, gap, space = 40, 70, 12
    bw = (width - 2 * m - gap * depth) / (depth + 1)

    def shift(node, dy):
        node["y"] += dy
        for child in node["children"]:
            shift(child, dy)

    def place(node, y):
        """Lay out the subtree from y downwards and return its bottom; a node taller than its children pushes the next subtree down."""
        node["x"] = m + node["depth"] * (bw + gap)
        if not node["children"]:
            node["h"] = max(f.need(bw, (), 14, node["name"], 14.5, vpad=9), 42)
            node["y"] = y + node["h"] / 2
            return y + node["h"]
        node["h"] = max(f.need(bw, (), 15, node["name"], 16, vpad=12), 52)
        bottom = y
        for child in node["children"]:
            bottom = place(child, bottom) + space
        bottom -= space
        if bottom - y < node["h"]:
            for child in node["children"]:
                shift(child, (node["h"] - (bottom - y)) / 2)
            bottom = y + node["h"]
        node["y"] = (node["children"][0]["y"] + node["children"][-1]["y"]) / 2
        return max(bottom, node["y"] + node["h"] / 2)

    def draw(node):
        for child in node["children"]:
            mid = node["x"] + bw + gap / 2
            f.arrow([(node["x"] + bw, node["y"]), (mid, node["y"]), (mid, child["y"]), (child["x"] - 3, child["y"])], "#8896A8", 1.6)
            draw(child)
        kind = "plain" if node["off"] else kinds[min(node["depth"], len(kinds) - 1)]
        f.box(node["x"], node["y"] - node["h"] / 2, bw, node["h"], kind=kind, title=node["name"], title_size=16 if node["children"] else 14.5,
              dash="6 4" if node["off"] else None, shadow=not node["off"])

    bottom = place(top_node, f.top + 8)
    draw(top_node)
    f.h = bottom + 22
    return f


def quadrant(title, items, x_label, y_label, corners, subtitle=None, width=1100) -> Fig:
    """四象限图：优先级评估。items 是 [(名称, 横向位置, 纵向位置, 颜色名), ...]，位置取 0 到 1（左下为 0, 0）；
    corners 是四个象限的名称，顺序为左上、右上、左下、右下。"""
    f = Fig(width, 100, title, subtitle)
    x0, y0, w, h = 110, f.top + 10, width - 170, 520
    fills = ("yellow", "green", "gray", "blue")
    for index, name in enumerate(corners):
        qx, qy = x0 + (index % 2) * w / 2, y0 + (index // 2) * h / 2
        f.rect(qx, qy, w / 2, h / 2, "#D5DCE6", PAL[fills[index]][1], 0, 1, opacity=0.55)
        f.text(qx + 14, qy + 20, name, 15, 700, PAL[fills[index]][2], "start")
    f.arrow([(x0, y0 + h), (x0 + w + 16, y0 + h)], INK, 2)
    f.arrow([(x0, y0 + h), (x0, y0 - 16)], INK, 2)
    f.text(x0 + w / 2, y0 + h + 30, x_label, 15, 700, HEAD)
    f.raw(f'<g transform="translate({x0 - 34},{y0 + h / 2}) rotate(-90)"><text font-family="{FONT}" font-size="15" font-weight="700" fill="{HEAD}" text-anchor="middle" dominant-baseline="central">{escape(y_label)}</text></g>')
    for name, px, py, *kind in items:
        kind = kind[0] if kind else "blue"
        cx, cy = x0 + px * w, y0 + (1 - py) * h
        f.raw(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="8" fill="{PAL[kind][0]}" stroke="#FFFFFF" stroke-width="2"/>')
        right = cx + 16 + tw(name, 14) < x0 + w
        f.text(cx + 14 if right else cx - 14, cy, name, 14, 600, INK, "start" if right else "end")
    f.h = y0 + h + 56
    return f


def journey(title, stages, subtitle=None, width=1500) -> Fig:
    """用户旅程图。stages 的每项是 {"name": 阶段, "action": 行为, "mood": 情绪 1 到 5, "pain": 痛点, "chance": 产品机会}；
    情绪最低的阶段自动标红。"""
    f = Fig(width, 100, title, subtitle)
    left, m = 130, 30
    cw = (width - left - m) / len(stages)
    y = f.top + 6
    lowest = min(stage.get("mood", 3) for stage in stages)

    def row(label, key, kind, size=14):
        nonlocal y
        h = max(max(f.need(cw - 12, stage.get(key, ""), size, pad=10) for stage in stages), 52)
        f.text(left - 16, y + h / 2, label, 15, 700, HEAD, "end")
        for i, stage in enumerate(stages):
            worst = key == "pain" and stage.get("mood", 3) == lowest
            f.box(left + i * cw + 6, y, cw - 12, h, stage.get(key, "") or "—", "red" if worst else kind, size, shadow=False, pad=10)
        y += h + 12

    for i, stage in enumerate(stages):
        f.rect(left + i * cw + 6, y, cw - 12, 40, PAL["blue"][0], PAL["blue"][0], 8, 0)
        f.text(left + (i + 0.5) * cw, y + 20, f"{i + 1}. {stage['name']}", 15.5, 700, "#FFFFFF")
    y += 52
    row("行为", "action", "plain")
    mood_h = 130
    f.text(left - 16, y + mood_h / 2, "情绪", 15, 700, HEAD, "end")
    f.rect(left + 6, y, width - left - m - 12, mood_h, "#D5DCE6", "#FAFBFC", 10, 1)
    f.text(left + 16, y + 16, "满意", 12, 500, MUTED, "start")
    f.text(left + 16, y + mood_h - 16, "不满", 12, 500, MUTED, "start")
    points = [(left + (i + 0.5) * cw, y + mood_h - 22 - (stage.get("mood", 3) - 1) / 4 * (mood_h - 44)) for i, stage in enumerate(stages)]
    f.arrow(points, "#5B6B7F", 2.2, head=False)
    for (px, py), stage in zip(points, stages):
        mood = stage.get("mood", 3)
        color = PAL["red" if mood == lowest else "green" if mood >= 4 else "yellow"][0]
        f.raw(f'<circle cx="{px:.1f}" cy="{py:.1f}" r="9" fill="{color}" stroke="#FFFFFF" stroke-width="2"/>')
    y += mood_h + 12
    row("痛点", "pain", "orange")
    row("产品机会", "chance", "green")
    f.h = y + 6
    return f


BUILDERS = {"Fig": Fig, "PAL": PAL, "tw": tw, "wrap": wrap, "layers": layers, "columns": columns, "chain": chain, "sequence": sequence,
            "grid": grid, "gantt": gantt, "bars": bars, "budget": budget, "tiers": tiers, "tree": tree, "quadrant": quadrant, "journey": journey}


# ---------- 命令行 ----------

def has_cjk_font() -> bool:
    if not shutil.which("fc-list"):
        return True
    listed = subprocess.run(["fc-list", ":lang=zh", "family"], capture_output=True, text=True).stdout
    return any(name in listed for name in CJK_FONTS)


def targets(path: Path, out: str | None) -> tuple[list[Path], Path]:
    if path.is_file():
        scripts, base = [path], path.parent
    elif (path / FIGURES_DIR).is_dir():
        scripts, base = sorted((path / FIGURES_DIR).glob("*.py")), path / FIGURES_DIR
    else:
        scripts, base = sorted(path.glob("*.py")), path
    if out:
        return scripts, Path(out)
    return scripts, base.parent / IMAGES_DIR if base.name == FIGURES_DIR else base


def command_render(args) -> int:
    if not has_cjk_font():
        print("错误：本机没有中文字体，图中的中文会显示成方框。修复：安装 Noto Sans CJK SC（例如 apt install fonts-noto-cjk）后重试")
        return 1
    failed = 0
    for raw in args.paths:
        scripts, out = targets(Path(raw).resolve(), args.out)
        if not scripts:
            print(f"错误：{raw} 中没有绘图脚本（*.py）。修复：工作项的绘图脚本放在 {FIGURES_DIR}/，一个脚本画一张图")
            failed += 1
        for script in scripts:
            Fig.created = []
            sys.path.insert(0, str(script.parent))
            try:
                runpy.run_path(str(script), init_globals=dict(BUILDERS))
            except Exception as error:
                print(f"错误：{script.name} 运行失败：{type(error).__name__}: {error}")
                failed += 1
                continue
            finally:
                sys.path.pop(0)
            if not Fig.created:
                print(f"错误：{script.name} 没有画图。修复：脚本中用 Fig(...) 或 layers、chain 等成图函数画一张图")
                failed += 1
            for index, fig in enumerate(Fig.created):
                name = script.stem + (f"-{index + 1}" if index else "")
                fig.save(script.with_name(name + ".svg"))
                png = fig.save(out / (name + ".png"), args.zoom)
                print(f"{png}（{fig.w * args.zoom:.0f} × {fig.h * args.zoom:.0f}）")
                for warning in dict.fromkeys(fig.warnings):
                    print(f"  提示：{warning}")
    print("检查结论：" + ("有图没有生成，修复后重试" if failed else "已生成。逐张打开看一遍：文字没有被遮挡或挤出方框、连线没有穿过文字，再插入文档"))
    return 1 if failed else 0


def command_examples(args) -> int:
    source = Path(__file__).resolve().parent.parent / "assets" / FIGURES_DIR
    target = Path(args.directory).resolve()
    target.mkdir(parents=True, exist_ok=True)
    for script in sorted(source.glob("*.py")):
        shutil.copyfile(script, target / script.name)
        print(target / script.name)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="vdh_figure", description="文档配图：运行绘图脚本，生成 SVG 与 PNG")
    sub = parser.add_subparsers(dest="command", required=True)
    render = sub.add_parser("render", help=f"运行绘图脚本并生成图片；给工作项目录时处理其中 {FIGURES_DIR}/ 下的全部脚本，PNG 写到 {IMAGES_DIR}/")
    render.add_argument("paths", nargs="+", help="绘图脚本、存放脚本的目录，或工作项目录")
    render.add_argument("--out", help=f"PNG 输出目录；默认是脚本所在 {FIGURES_DIR}/ 旁边的 {IMAGES_DIR}/，脚本不在 {FIGURES_DIR}/ 中时与脚本同目录")
    render.add_argument("--zoom", type=float, default=2, help="放大倍数，默认 2")
    render.set_defaults(func=command_render)
    examples = sub.add_parser("examples", help="把各类图的示例脚本复制到指定目录，照着改")
    examples.add_argument("directory")
    examples.set_defaults(func=command_examples)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
