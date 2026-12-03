# /// script
# requires-python = ">=3.10"
# dependencies = [
#     "markdown-it-py>=3.0",
#     "PyYAML>=6.0",
# ]
# ///
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote

import yaml
from markdown_it import MarkdownIt

SKILL_DIR = Path(__file__).resolve().parent.parent
TEMPLATE_DIR = SKILL_DIR / "assets" / "templates"
PROFILE_TEMPLATE = SKILL_DIR / "assets" / "profile-template.md"

PROFILE_DIR = ".vdh"
PROFILE_FILE = "profile.md"
PROFILE_ENV = "VDH_PROFILE"
PROFILE_KEYS = ("project", "issue_key", "ones_root")
ARCHIVE_MODES = ("confirm", "auto")
SERVICE_URL_KEYS = ("ones_site", "confluence_site", "sonarqube_site", "review_board_url", "devops_url")
PROFILE_SECTIONS = ("项目概况", "仓库", "领域技能路由", "提交与评审", "验证环境", "设计检查补充", "代码审计", "安全规则")
OPTIONAL_PROFILE_SECTIONS = ("界面原型", "AI 视觉测试")
DEFAULT_ISSUE_KEY = "[A-Z][A-Z0-9]*-[0-9]+"

WORKITEMS_DIR = Path(PROFILE_DIR) / "workitems"
OLD_WORKITEMS_DIR = Path("docs") / "workitems"
META = "workitem.yaml"
NOTES = "notes.md"
IMAGES_DIR = "images"
TROUBLESHOOTING_DIR = "troubleshooting"
EXPORT_DIR = ".ones"
LEGACY_DIR = "legacy"
LEGACY_LEDGER = "workitem.json"

TYPES = {"feature": "需求开发", "bugfix": "缺陷修复", "troubleshoot": "问题定位"}
CHECKLIST_SECTION = "验收 Checklist"
CHECKLIST_HEADERS = ["编号", "完成标准", "验证方式", "结果", "依据"]
RESULTS = ("通过", "不通过", "不涉及", "待验证")

AUDIT_SUMMARY_HEADERS = ["维度", "结论", "关键数据", "依据"]
AUDIT_DIMENSIONS = ("代码质量", "编程规范", "开源许可", "自主可控率", "安全漏洞")
AUDIT_RESULTS = ("通过", "有风险", "不通过", "不涉及")
REVIEW_HEADERS = ["编号", "级别", "位置", "问题", "建议", "处理"]
REVIEW_LEVELS = ("阻断", "严重", "一般", "建议")
REVIEW_ACTIONS = ("已修复", "接受风险", "后续处理", "不修改")

CONTAINER_BODY = "本阶段文档见下列子页面，每篇顶部注明原作者。"
TROUBLESHOOTING_CONTAINER = "06.问题定位记录"
TROUBLESHOOTING_SUFFIX = " · 问题定位"
TROUBLESHOOTING_SECTIONS = ("0. 文档信息", "基本信息", "1 结论", "2 问题现象", "3 排查过程", "4 根因", "5 处理与验证", "6 遗留问题与预防", "7 相关信息")
TROUBLESHOOTING_STAGE = "06"
AUDIT_STAGE = "05"
AUDIT_DOC = "05-audit.md"
AUDIT_SECTION = "5 代码审计"
DESIGN_STAGE = "02"
HLD_DOC = "02-hld.md"
LLD_DOC = "02-lld.md"
DRAWING_LANGUAGES = ("mermaid", "plantuml", "puml", "dot", "graphviz")
LONG_DOC = 30000
LONG_CONCLUSION = 600
PLAIN_WORDS = {"ONES", "PRD", "HLD", "LLD", "Checklist", "AI", "ID", "KB", "MB", "GB", "TB", "ms", "px"}
VERSION_RE = re.compile(r"[Vv]\d+(?:\.\d+)*|V\d{3}R\d{3}(?:C\d{2})?(?:B\d{3})?")


@dataclass(frozen=True)
class Doc:
    file: str
    template: str
    title: str
    container: str | None
    sections: tuple[str, ...]
    optional: tuple[str, ...] = ()
    glossary: str | None = None
    lead: bool = False


HLD_PLAN = "12. 对 Story 拆分 / LLD 的指引"
DOCS = {
    "feature": (
        Doc("01-requirements.md", "01-requirements.md", "需求 PRD", "01.需求PRD", ("0. 文档信息", "结论", "1 文档概述", "2 背景与问题", "3 产品定位与价值", "4 用户与场景", "5 能做什么", "6 不能做什么", "7 关键规格", "8 泛化性", "9 总体设计与流程", "10 功能详述", "11 验收标准", "12 上线计划与风险", "13 关键调整", "14 专业术语表"), glossary="14 专业术语表"),
        Doc(HLD_DOC, HLD_DOC, "概要设计（HLD）", "02.方案设计", ("0. 文档信息", "1. 覆盖范围与可追溯性（必填）", "2. 背景与目标", "3. 需求概要", "4. 总体架构设计", "5. 软件设计", "6. 接口设计", "7. 数据设计", "8. 关键流程 / 时序", "9. 非功能性设计（NFR）", "10. 依赖与集成", "11. 兼容性、迁移与回滚", HLD_PLAN, "13. 测试考量", "14. 风险、假设与待决项", "15. 评审记录", "16. 变更记录", "17. 参考资料", "附录 A 专业术语对照表"), glossary="附录 A 专业术语对照表", lead=True),
        Doc(LLD_DOC, LLD_DOC, "详细设计（LLD）", "02.方案设计", ("0. 文档信息", "结论", "1 模块与代码落点", "2 接口设计", "3 数据设计", "4 配置与部署", "5 关键逻辑", "6 测试设计", "7 关键调整", "附录 标识符对照表")),
        Doc("03-development.md", "03-development.md", "开发管理", "03.开发管理", ("0. 文档信息", "结论", "1 改动清单", "2 实现要点", "3 自测", "4 已知限制")),
        Doc("04-acceptance.md", "04-acceptance.md", "测试验收", "04.测试验收", ("0. 文档信息", "结论", "1 验收 Checklist", "2 回归", "3 遗留问题与风险", "4 确认记录")),
        Doc("05-audit.md", "05-audit.md", "代码审计报告", "05.代码审计", ("0. 文档信息", "结论", "1 审计范围", "2 审计结果汇总", "3 评审意见", "4 开源组件与许可证", "5 代码自主可控率", "6 安全漏洞", "7 遗留风险")),
    ),
    "bugfix": (
        Doc("record.md", "bugfix-record.md", "缺陷修复记录", None, ("0. 文档信息", "结论", "1 现象与复现", "2 根因", "3 修复", "4 验收 Checklist", "5 代码审计", "6 确认记录")),
    ),
    "troubleshoot": (),
}
# 4.x 及更早版本的方案设计是一篇文档；已有的工作项继续按旧章节检查与归档
OLD_DESIGN = Doc("02-design.md", "", "方案设计", "02.方案设计", ("结论", "1 方案概述", "2 关键决策", "3 接口、数据与配置变更", "4 安全与风险", "5 三方件与合规风险", "6 测试策略", "7 关键调整", "8 确认记录"))
# vdh 5.1 及更早版本的概要设计是自定的 12 章；已有的工作项继续按旧章节检查与归档
OLD_HLD = Doc(HLD_DOC, HLD_DOC, "概要设计（HLD）", "02.方案设计", ("结论", "1 范围与目标", "2 总体架构", "3 核心设计", "4 关键决策", "5 接口与数据概览", "6 安全与质量", "7 三方件与合规风险", "8 测试策略", "9 风险与待决项", "10 实施计划", "11 关键调整", "12 确认记录", "附录 专业术语对照表"), glossary="附录 专业术语对照表")
CONFIRM_SECTIONS = ("确认记录", "评审记录")
STAGE_CHOICES = (*dict.fromkeys(doc.file[:2] for doc in DOCS["feature"]), TROUBLESHOOTING_STAGE)

IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp"}

SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
DATE_RE = re.compile(r"^[0-9]{8}$")
COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
FRONTMATTER_RE = re.compile(r"\A---\n(.*?)\n---\n?(.*)\Z", re.S)
IMAGE_RE = re.compile(r"!\[([^\]]*)\]\(([^)\s]+)\)")
IMAGE_LINE_RE = re.compile(r"^!\[([^\]]*)\]\(([^)\s]+)\)\s*$")
FIGURE_RE = re.compile(r"^图 ?\d+")
FENCE_RE = re.compile(r"^(```|~~~)[^\n]*\n.*?^\1[ \t]*$", re.S | re.M)
URL_RE = re.compile(r"https?://[^\s)）>」]+")
WORD_RE = re.compile(r"(?<![0-9A-Za-z_.])(?:[A-Za-z][A-Za-z0-9_.+#/-]*[A-Za-z0-9+#]|[A-Za-z])")
LINK_RE = re.compile(r"(?<!!)\[([^\]]*)\]\(([^)\s]+)\)")
SECRET_PATTERNS = (
    ("私钥", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("口令或令牌", re.compile(r"(?i)\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\b\s*[:=]\s*['\"]?(?![<{$*【])[^\s'\"]{6,}")),
    ("GitHub 令牌", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b")),
    ("AWS 访问密钥", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
)

MD = MarkdownIt("commonmark").enable("table")


def today() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def git_ok(repo: Path, *args: str) -> bool:
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True).returncode == 0


def git_out(repo: Path, *args: str) -> str:
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8")
    return result.stdout if result.returncode == 0 else ""


def in_dir(path: Path, directory: Path) -> bool:
    return path.parent.parts[-len(directory.parts):] == directory.parts


def workspace_of(workitem_dir: Path) -> Path:
    if in_dir(workitem_dir, WORKITEMS_DIR):
        return workitem_dir.parents[2]
    hint = "这是旧位置的工作项，运行 vdh new --adopt <目录> 移到新位置" if in_dir(workitem_dir, OLD_WORKITEMS_DIR) else "用 vdh new 创建工作项"
    raise SystemExit(f"{workitem_dir} 不在工作区的 {WORKITEMS_DIR.as_posix()}/ 中。{hint}")


def ignore_problems(workspace: Path, workitem_dir: Path) -> list[str]:
    if not git_ok(workspace, "rev-parse", "--git-dir"):
        return []
    rel = workitem_dir.relative_to(workspace).as_posix()
    if not git_ok(workspace, "check-ignore", "-q", "--no-index", f"{rel}/{META}"):
        top = git_out(workspace, "rev-parse", "--show-toplevel").strip()
        prefix = git_out(workspace, "rev-parse", "--show-prefix").strip()
        return [f"工作区所在的 git 仓库 {top} 没有忽略工作项目录。修复：在 {top}/.gitignore 中加入一行 /{prefix}{WORKITEMS_DIR.as_posix()}/"]
    tracked = git_out(workspace, "ls-files", "--", rel).split()
    if tracked:
        return [f"工作项目录中有文件被 git 跟踪：{'、'.join(tracked[:5])}。修复：git rm --cached <文件>，工作项目录不提交"]
    return []


def template_text(name: str, title: str) -> str:
    return (TEMPLATE_DIR / name).read_text(encoding="utf-8").replace("{title}", title)


@dataclass
class Profile:
    path: Path | None
    meta: dict
    body: str

    @property
    def issue_key(self) -> str:
        return str(self.meta.get("issue_key") or DEFAULT_ISSUE_KEY)

    def issue_matches(self, key: str) -> bool:
        return re.fullmatch(self.issue_key, key) is not None

    @property
    def auto_archive(self) -> bool:
        return self.meta.get("ones_archive") == "auto"


def find_profile(start: Path) -> Path | None:
    if os.environ.get(PROFILE_ENV):
        return Path(os.environ[PROFILE_ENV]).expanduser().resolve()
    for directory in [start, *start.parents]:
        candidate = directory / PROFILE_DIR / PROFILE_FILE
        if candidate.is_file():
            return candidate
    candidate = Path.home() / PROFILE_DIR / PROFILE_FILE
    return candidate if candidate.is_file() else None


def load_profile(start: Path) -> Profile:
    path = find_profile(start)
    if path is None:
        return Profile(None, {}, "")
    if not path.is_file():
        raise SystemExit(f"{PROFILE_ENV} 指向的项目配置不存在：{path}")
    return load_profile_file(path)


def load_profile_file(path: Path) -> Profile:
    match = FRONTMATTER_RE.match(path.read_text(encoding="utf-8").replace("\r\n", "\n"))
    if not match:
        raise SystemExit(f"{path} 开头需要以 --- 包围的 YAML 头部，格式见 {PROFILE_TEMPLATE}")
    try:
        meta = yaml.safe_load(match.group(1)) or {}
    except yaml.YAMLError as error:
        raise SystemExit(f"{path} 的 YAML 头部无法解析：{error}")
    if not isinstance(meta, dict):
        raise SystemExit(f"{path} 的 YAML 头部必须是键值映射")
    return Profile(path, meta, match.group(2))


def is_string_list(value) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def check_profile(profile: Profile) -> list[str]:
    errors = [f"YAML 头部缺少 {key}" for key in PROFILE_KEYS if not profile.meta.get(key)]
    try:
        re.compile(profile.issue_key)
    except re.error as error:
        errors.append(f"issue_key 不是有效的正则表达式：{error}")
    if profile.meta.get("ones_archive") not in (None, *ARCHIVE_MODES):
        errors.append(f"ones_archive 只能是 {'、'.join(ARCHIVE_MODES)}：confirm 每次归档前取得用户同意，auto 预先授权在本工作项的页面下新建或更新")
    if profile.meta.get("extra_skills") is not None and not is_string_list(profile.meta["extra_skills"]):
        errors.append("extra_skills 必须是扩展技能名的列表，例如 [ones-mcp, team-code-submit]")
    for key in SERVICE_URL_KEYS:
        value = profile.meta.get(key)
        if value is not None and not (isinstance(value, str) and re.fullmatch(r"https?://\S+", value)):
            errors.append(f"{key} 必须是 http 或 https 地址")
    audit = profile.meta.get("audit") or {}
    if not isinstance(audit, dict):
        errors.append("audit 必须是键值映射")
        audit = {}
    for key in ("block_severities", "internal_packages", "third_party_paths", "exclude_paths", "trivy_args"):
        if audit.get(key) is not None and not is_string_list(audit[key]):
            errors.append(f"audit.{key} 必须是字符串列表")
    licenses = audit.get("licenses") or {}
    if not isinstance(licenses, dict) or any(key not in ("allow", "review", "deny") or not is_string_list(value) for key, value in licenses.items()):
        errors.append("audit.licenses 只能包含 allow、review、deny 三个字符串列表")
    autonomy = audit.get("autonomy_min") or {}
    if not isinstance(autonomy, dict) or any(key not in ("code", "dependency") or not (value is None or isinstance(value, (int, float))) for key, value in autonomy.items()):
        errors.append("audit.autonomy_min 只能包含 code、dependency，值为百分比数字或 null")
    sections = h2_sections(strip_comments(profile.body))
    for title in PROFILE_SECTIONS:
        if title not in sections:
            errors.append(f"缺少章节「{title}」")
        elif not sections[title].strip():
            errors.append(f"「{title}」没有内容，不涉及时写「不涉及」")
    for title in OPTIONAL_PROFILE_SECTIONS:
        if title in sections and not sections[title].strip():
            errors.append(f"「{title}」没有内容，不涉及时写「不涉及」或删除本章节")
    return errors


def load_meta(workitem_dir: Path) -> dict:
    path = workitem_dir / META
    if not path.is_file():
        hint = "这是旧格式的工作项，先运行 vdh new --adopt <目录> --type <类型>" if (workitem_dir / LEGACY_LEDGER).is_file() else "用 vdh new 创建工作项"
        raise SystemExit(f"{workitem_dir} 中没有 {META}。{hint}")
    meta = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    if meta.get("type") not in TYPES:
        raise SystemExit(f"{path} 的 type 必须是 {'、'.join(TYPES)} 之一")
    return meta


def strip_comments(text: str) -> str:
    return COMMENT_RE.sub("", text)


def h1_of(text: str) -> str | None:
    tokens = MD.parse(text)
    for index, token in enumerate(tokens):
        if token.type == "heading_open" and token.tag == "h1":
            return tokens[index + 1].content.strip()
    return None


def h2_sections(text: str) -> dict[str, str]:
    lines = text.split("\n")
    tokens = MD.parse(text)
    heads = [(token.map[0], tokens[i + 1].content.strip()) for i, token in enumerate(tokens) if token.type == "heading_open" and token.tag == "h2"]
    sections = {}
    for index, (start, title) in enumerate(heads):
        stop = heads[index + 1][0] if index + 1 < len(heads) else len(lines)
        sections[title] = "\n".join(lines[start + 1:stop])
    return sections


def lead_text(text: str) -> str:
    """一级标题之后、第一个二级标题之前的开头概述。"""
    lines = text.split("\n")
    tokens = MD.parse(text)
    heads = [(token.map, token.tag) for token in tokens if token.type == "heading_open" and token.tag in ("h1", "h2")]
    start = next((span[1] for span, tag in heads if tag == "h1"), 0)
    stop = next((span[0] for span, tag in heads if tag == "h2" and span[0] >= start), len(lines))
    return "\n".join(lines[start:stop])


def has_content(text: str) -> bool:
    in_head = in_heading = False
    for token in MD.parse(text):
        if token.type in ("thead_open", "thead_close"):
            in_head = token.type == "thead_open"
        elif token.type in ("heading_open", "heading_close"):
            in_heading = token.type == "heading_open"
        elif token.type == "inline" and token.content.strip() and not in_head and not in_heading:
            return True
        elif token.type in ("fence", "code_block", "html_block") and token.content.strip():
            return True
    return False


def table_rows(text: str) -> tuple[list[str], list[list[str]]]:
    headers: list[str] = []
    rows: list[list[str]] = []
    current: list[str] | None = None
    in_head = False
    tokens = MD.parse(text)
    for index, token in enumerate(tokens):
        if token.type == "thead_open":
            in_head = True
        elif token.type == "thead_close":
            in_head = False
        elif token.type == "tr_open":
            current = []
        elif token.type in ("th_open", "td_open") and current is not None:
            current.append(tokens[index + 1].content.strip() if tokens[index + 1].type == "inline" else "")
        elif token.type == "tr_close" and current is not None:
            if in_head:
                headers.extend(current)
            else:
                rows.append(current)
            current = None
        elif token.type == "table_close" and headers:
            break
    return headers, rows


def is_local(target: str) -> bool:
    return "://" not in target and not target.startswith(("#", "mailto:", "ones-resource:"))


def references(text: str) -> tuple[list[str], list[str]]:
    lines = text.split("\n")
    found: list[str] = []
    problems: list[str] = []
    for number, line in enumerate(lines):
        for match in IMAGE_RE.finditer(line):
            target = unquote(match.group(2))
            if not is_local(target):
                continue
            standalone = IMAGE_LINE_RE.match(line) and (number == 0 or not lines[number - 1].strip()) and (number == len(lines) - 1 or not lines[number + 1].strip())
            if not standalone:
                problems.append(f"图片 {target} 需要单独成段：前后空行，单独一行 ![说明]({target})，不写在列表、表格或引用中")
            elif Path(target).suffix.lower() not in IMAGE_SUFFIXES:
                problems.append(f"{target} 不是图片。修复：只插入截图；日志、命令输出等过程件不保存，把结论写进总结")
            else:
                found.append(target)
        for match in LINK_RE.finditer(line):
            target = unquote(match.group(2))
            if is_local(target):
                problems.append(f"链接了本地文件 {target}。修复：不保存过程件，把关键信息直接写进总结（Checklist 的依据写测试名、命令与结果摘要）；截图用单独一行 ![说明]({IMAGES_DIR}/文件名) 插入")
    return found, problems


def audit_enabled(workitem_dir: Path, meta: dict) -> bool:
    if "audit" in meta:
        return meta["audit"] is True
    return meta["type"] == "bugfix" or (workitem_dir / AUDIT_DOC).exists()


def old_design(workitem_dir: Path) -> bool:
    return (workitem_dir / OLD_DESIGN.file).is_file() and not (workitem_dir / HLD_DOC).is_file()


def old_hld(workitem_dir: Path) -> bool:
    path = workitem_dir / HLD_DOC
    return path.is_file() and OLD_HLD.sections[1] in h2_sections(strip_comments(path.read_text(encoding="utf-8")))


def workitem_docs(workitem_dir: Path, meta: dict) -> tuple[Doc, ...]:
    docs = DOCS[meta["type"]]
    if meta["type"] == "feature" and old_design(workitem_dir):
        docs = tuple(OLD_DESIGN if doc.file == HLD_DOC else doc for doc in docs if doc.file != LLD_DOC)
    elif meta["type"] == "feature" and old_hld(workitem_dir):
        docs = tuple(OLD_HLD if doc.file == HLD_DOC else doc for doc in docs)
    if not audit_enabled(workitem_dir, meta):
        docs = tuple(doc for doc in docs if doc.file != AUDIT_DOC)
    return tuple(doc for doc in docs if doc.file != LLD_DOC or (workitem_dir / LLD_DOC).is_file())


def untouched(path: Path, doc: Doc) -> bool:
    """模板自带的「0. 文档信息」是占位表，不算已经动笔。"""
    sections = h2_sections(strip_comments(path.read_text(encoding="utf-8")))
    return not any(has_content(sections.get(title, "")) for title in doc.sections if title != "0. 文档信息")


def troubleshooting_records(workitem_dir: Path) -> list[Path]:
    directory = workitem_dir / TROUBLESHOOTING_DIR
    return sorted(directory.glob("*.md")) if directory.is_dir() else []


class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.notices: list[str] = []

    def error(self, message: str) -> None:
        self.errors.append(message)

    def notice(self, message: str) -> None:
        self.notices.append(message)


def check_sections(report: Report, path: Path, required: tuple[str, ...]) -> dict[str, str]:
    sections = h2_sections(strip_comments(path.read_text(encoding="utf-8")))
    for title in required:
        if title not in sections:
            report.error(f"{path.name} 缺少章节「{title}」。修复：按模板补上该章节")
        elif not has_content(sections[title]) and title.endswith(CONFIRM_SECTIONS):
            report.error(f"{path.name} 的「{title}」没有内容。修复：请用户确认后，写明确认人、时间与确认原话；用户确认之前不能归档，也不能进入下一阶段")
        elif not has_content(sections[title]):
            report.error(f"{path.name} 的「{title}」没有内容。修复：填写内容，不涉及时写「不涉及」并说明依据")
    return sections


def plain_text(text: str) -> str:
    text = FENCE_RE.sub("", text)
    text = IMAGE_RE.sub(lambda match: match.group(1), text)
    text = LINK_RE.sub(lambda match: match.group(1), text)
    return URL_RE.sub("", text)


def check_readability(report: Report, path: Path, doc: Doc, sections: dict[str, str], profile: Profile, meta: dict) -> None:
    """需求 PRD 与概要设计是给人评审的：提示文本绘图、没有图、术语表之外的英文和过长的篇幅。只提示，不阻止归档。"""
    text = strip_comments(path.read_text(encoding="utf-8"))
    drawings = [token.info.strip().split()[0].lower() for token in MD.parse(text) if token.type == "fence" and token.info.strip()]
    drawings = [name for name in drawings if name in DRAWING_LANGUAGES]
    if drawings:
        report.notice(f"{path.name} 有 {len(drawings)} 处用 {'、'.join(dict.fromkeys(drawings))} 画的图：评审的人不容易看清。修复：用 vdh_figure 画成图片后插入，画法见入口技能的 references/figures.md")
    if not IMAGE_RE.search(text):
        report.notice(f"{path.name} 没有一张图。修复：架构、流程、边界等内容先画图再写文字，画法见入口技能的 references/figures.md")
    glossary = sections.get(doc.glossary, "")
    names = " ".join(str(name) for name in [meta.get("repo"), *(meta.get("repos") or []), meta.get("owner"), meta.get("sprint")] if name)
    known = {word.lower() for word in WORD_RE.findall(f"{glossary} {names}")} | {word.lower() for word in PLAIN_WORDS}
    lead = lead_text(text) if doc.lead else ""
    body = plain_text("\n".join([lead, *(content for title, content in sections.items() if title != doc.glossary and not title.endswith(CONFIRM_SECTIONS))]))
    body = re.sub(profile.issue_key, "", body)
    counts: dict[str, int] = {}
    for word in WORD_RE.findall(body):
        if len(word) > 1 and word.lower() not in known and not VERSION_RE.fullmatch(word):
            counts[word] = counts.get(word, 0) + 1
    if counts:
        top = sorted(counts, key=lambda word: -counts[word])[:8]
        report.notice(f"{path.name} 正文有 {len(counts)} 个英文词不在「{doc.glossary}」中，例如 {'、'.join(top)}。修复：改用中文名称；绕不开的专有名词收进术语表，英文标识符写进详细设计")
    length = len(re.sub(r"\s", "", plain_text(text)))
    if length > LONG_DOC:
        report.notice(f"{path.name} 正文约 {length // 1000} 千字，评审的人很难读完。修复：正文只留结论和判断需要的内容，细节移到详细设计，过程移到 notes.md")
    conclusion = len(re.sub(r"\s", "", plain_text(lead) if doc.lead else sections.get("结论", "")))
    if conclusion > LONG_CONCLUSION:
        report.notice(f"{path.name} 的{'开头概述' if doc.lead else '「结论」'}约 {conclusion} 字。修复：压缩到五句以内，只写结果，过程和细节放到正文")


def check_checklist(report: Report, path: Path, sections: dict[str, str]) -> None:
    title = next((name for name in sections if CHECKLIST_SECTION in name), None)
    if title is None:
        return
    headers, rows = table_rows(sections[title])
    if headers != CHECKLIST_HEADERS:
        report.error(f"{path.name} 的「{title}」需要一个表格，表头为「{' | '.join(CHECKLIST_HEADERS)}」")
        return
    if not rows:
        report.error(f"{path.name} 的「{title}」没有条目。修复：每条完成标准一行")
    for row in rows:
        row = row + [""] * (len(CHECKLIST_HEADERS) - len(row))
        item, _, _, result, basis = row[:5]
        label = item or "（未编号）"
        if result not in RESULTS:
            report.error(f"{path.name} Checklist {label} 的结果「{result}」无效，只能是 {'、'.join(RESULTS)}")
        elif result == "待验证":
            report.error(f"{path.name} Checklist {label} 还没有验证。修复：完成验证、填写结果与依据后再归档")
        elif result == "不通过":
            report.notice(f"{path.name} Checklist {label} 不通过：确认用户接受后，在遗留问题中写明后续处理")
        if result in ("通过", "不通过") and not basis:
            report.error(f"{path.name} Checklist {label} 没有依据。修复：一句话写清怎么证明的，例如测试名、命令与结果摘要、人工检查看到了什么")


def padded(row: list[str], width: int) -> list[str]:
    return (row + [""] * width)[:width]


def check_audit(report: Report, path: Path, sections: dict[str, str]) -> None:
    summary = next((name for name in sections if "审计结果汇总" in name or name.endswith("代码审计")), None)
    if summary is not None:
        headers, rows = table_rows(sections[summary])
        if headers != AUDIT_SUMMARY_HEADERS:
            report.error(f"{path.name} 的「{summary}」需要一个表格，表头为「{' | '.join(AUDIT_SUMMARY_HEADERS)}」")
        else:
            seen = [padded(row, 4)[0] for row in rows]
            missing = [name for name in AUDIT_DIMENSIONS if name not in seen]
            if missing or len(seen) != len(set(seen)) or set(seen) - set(AUDIT_DIMENSIONS):
                report.error(f"{path.name} 的「{summary}」每个维度一行，只能是：{'、'.join(AUDIT_DIMENSIONS)}" + (f"；缺少 {'、'.join(missing)}" if missing else ""))
            for row in rows:
                dimension, result, _, basis = padded(row, 4)
                if result not in AUDIT_RESULTS:
                    report.error(f"{path.name} 审计维度「{dimension}」的结论「{result}」无效，只能是 {'、'.join(AUDIT_RESULTS)}")
                elif result != "不涉及" and not basis:
                    report.error(f"{path.name} 审计维度「{dimension}」没有依据。修复：写明用的工具与结果摘要，例如「Trivy 0.56：新增 HIGH 0 个」")
                if result == "不通过":
                    report.notice(f"{path.name} 审计维度「{dimension}」不通过：确认用户接受后，在遗留风险中写明接受人与后续处理")
    review = next((name for name in sections if "评审意见" in name), None)
    if review is None:
        return
    headers, rows = table_rows(sections[review])
    if not headers:
        return
    if headers != REVIEW_HEADERS:
        report.error(f"{path.name} 的「{review}」表头应为「{' | '.join(REVIEW_HEADERS)}」")
        return
    for row in rows:
        item, level, _, _, _, action = padded(row, 6)
        label = item or "（未编号）"
        if level not in REVIEW_LEVELS:
            report.error(f"{path.name} 评审意见 {label} 的级别「{level}」无效，只能是 {'、'.join(REVIEW_LEVELS)}")
        if action not in REVIEW_ACTIONS:
            report.error(f"{path.name} 评审意见 {label} 的处理「{action}」无效，只能是 {'、'.join(REVIEW_ACTIONS)}")
        elif level == "阻断" and action not in ("已修复", "接受风险"):
            report.error(f"{path.name} 评审意见 {label} 是阻断项，处理只能是「已修复」或经用户确认的「接受风险」")
        elif action == "接受风险":
            report.notice(f"{path.name} 评审意见 {label} 接受风险：在遗留风险中写明接受人与原话")


def check_references(report: Report, workitem_dir: Path, path: Path, text: str) -> list[Path]:
    found, problems = references(text)
    for problem in problems:
        report.error(f"{path.name}：{problem}")
    files: list[Path] = []
    images = (workitem_dir / IMAGES_DIR).resolve()
    for reference in found:
        target = (path.parent / reference).resolve()
        if images not in target.parents:
            report.error(f"{path.name} 插入的图片 {reference} 不在工作项的 {IMAGES_DIR}/ 中。修复：复制到 {IMAGES_DIR}/ 后引用")
        elif not target.is_file():
            report.error(f"{path.name} 插入的图片不存在：{reference}")
        elif target in files:
            report.error(f"{path.name} 多次插入同一张图片：{reference}。修复：只保留一处")
        else:
            files.append(target)
    return files


def check_secrets(report: Report, workitem_dir: Path, paths: list[Path]) -> None:
    for path in paths:
        text = strip_comments(path.read_text(encoding="utf-8", errors="replace"))
        for label, pattern in SECRET_PATTERNS:
            if pattern.search(text):
                report.error(f"{path.relative_to(workitem_dir)} 中疑似有{label}。修复：删除或替换为 ***，不上传到 ONES")
                break


def stage_docs(workitem_dir: Path, meta: dict, stage: str | None) -> tuple[Doc, ...]:
    kind = meta["type"]
    if stage is None:
        return workitem_docs(workitem_dir, meta)
    if stage == TROUBLESHOOTING_STAGE:
        return ()
    if kind != "feature":
        raise SystemExit(f"--stage {stage} 只用于需求开发；{TYPES[kind]}在完成时整体归档，可以用 --stage {TROUBLESHOOTING_STAGE} 单独归档问题定位记录")
    if stage == AUDIT_STAGE and not audit_enabled(workitem_dir, meta):
        raise SystemExit(f"本工作项没有选择代码审计（{META} 的 audit 为 false），没有阶段 {AUDIT_STAGE}。用户要求审计时先运行 vdh audit <工作项目录>")
    return tuple(doc for doc in workitem_docs(workitem_dir, meta) if doc.file[:2] == stage)


def skip_lld(workitem_dir: Path, doc: Doc, stage: str | None) -> bool:
    """详细设计在概要设计确认之后才写：按阶段归档时，还没动笔的详细设计先不处理。"""
    path = workitem_dir / doc.file
    return doc.file == LLD_DOC and stage is not None and path.is_file() and untouched(path, doc)


def check_workitem(workitem_dir: Path, stage: str | None = None) -> tuple[dict, Profile, Report]:
    meta = load_meta(workitem_dir)
    profile = load_profile(workitem_dir)
    docs = stage_docs(workitem_dir, meta, stage)
    audit = audit_enabled(workitem_dir, meta)
    report = Report()
    if profile.path is None:
        report.notice(f"没有找到项目配置 {PROFILE_DIR}/{PROFILE_FILE}，工作项编号按通用格式检查；归档前用 vdh profile 确认配置")
    kind = meta["type"]
    if kind in ("feature", "bugfix"):
        for key in ("ones_key", "ones_url", "sprint"):
            if not meta.get(key):
                report.error(f"{META} 缺少 {key}，归档到 ONES 时需要。修复：填写 ONES 工作项编号、链接与迭代")
    if "audit" in meta and not isinstance(meta["audit"], bool):
        report.error(f"{META} 的 audit 只能是 true 或 false：是否选择做代码审计")
    if kind == "troubleshoot" and not meta.get("ones_key") and not meta.get("sprint"):
        report.error(f"{META} 需要 ones_key 或 sprint，用来确定问题定位记录在 ONES 上的位置")
    if meta.get("ones_key") and not profile.issue_matches(str(meta["ones_key"])):
        report.error(f"{META} 的 ones_key 不符合项目配置的工作项编号格式 {profile.issue_key}")
    for problem in ignore_problems(workspace_of(workitem_dir), workitem_dir):
        report.error(problem)
    if OLD_DESIGN in docs:
        report.notice(f"{OLD_DESIGN.file} 是旧版的方案设计（一篇文档），继续按旧章节检查与归档；新建的工作项分为概要设计 {HLD_DOC} 与详细设计 {LLD_DOC}")
    if OLD_HLD in docs:
        report.notice(f"{HLD_DOC} 是旧版的概要设计（自定的 12 章），继续按旧章节检查与归档；改为公司 HLD 模板的 0～17 节时，按 {TEMPLATE_DIR / HLD_DOC} 重新整理")
    scanned: list[Path] = []
    for doc in docs:
        path = workitem_dir / doc.file
        if not path.is_file():
            report.error(f"缺少 {doc.file}。修复：从 {TEMPLATE_DIR / doc.template} 复制后填写")
            continue
        if skip_lld(workitem_dir, doc, stage):
            report.notice(f"{doc.file} 还没有写，本次只处理概要设计。开发前写好详细设计，再用 --stage {DESIGN_STAGE} 归档一次；不需要详细设计时删除该文件，并在概要设计「{HLD_PLAN}」写明理由")
            continue
        if doc.file == LLD_DOC and untouched(path, doc):
            report.error(f"{doc.file} 还没有写。修复：按模板填写；不需要详细设计时删除该文件，并在概要设计「{HLD_PLAN}」写明理由")
            continue
        sections = check_sections(report, path, doc.sections)
        if doc.lead and not has_content(lead_text(strip_comments(path.read_text(encoding="utf-8")))):
            report.error(f"{path.name} 标题下没有开头概述。修复：在「{doc.sections[0]}」之前用不超过五句写清采用的方案、改动的部分、主要风险与对策、分几步做完和评审状态")
        if doc.glossary:
            check_readability(report, path, doc, sections, profile, meta)
        check_checklist(report, path, sections)
        if audit:
            check_audit(report, path, sections)
        elif AUDIT_SECTION in sections:
            headers, rows = table_rows(sections[AUDIT_SECTION])
            if headers == AUDIT_SUMMARY_HEADERS and any(not padded(row, 4)[1] for row in rows):
                report.error(f"{path.name} 的「{AUDIT_SECTION}」还是空的汇总表，本工作项没有选择代码审计。修复：删除表格，写「跳过：用户未选择代码审计」；用户要求审计时先运行 vdh audit <工作项目录>")
        scanned += [path, *check_references(report, workitem_dir, path, strip_comments(path.read_text(encoding="utf-8")))]
    records = troubleshooting_records(workitem_dir) if stage in (None, TROUBLESHOOTING_STAGE) else []
    if (kind == "troubleshoot" or stage == TROUBLESHOOTING_STAGE) and not records:
        report.error(f"{TROUBLESHOOTING_DIR}/ 中没有问题定位记录。修复：从 {TEMPLATE_DIR / 'troubleshooting.md'} 复制后填写")
    for path in records:
        text = path.read_text(encoding="utf-8")
        title = h1_of(strip_comments(text))
        if not title or not title.endswith(TROUBLESHOOTING_SUFFIX.strip()) or title == TROUBLESHOOTING_SUFFIX.strip():
            report.error(f"{TROUBLESHOOTING_DIR}/{path.name} 第一行需要一级标题「# 模块 现象{TROUBLESHOOTING_SUFFIX}」")
        check_sections(report, path, TROUBLESHOOTING_SECTIONS)
        scanned += [path, *check_references(report, workitem_dir, path, strip_comments(text))]
    check_secrets(report, workitem_dir, scanned)
    return meta, profile, report


def print_report(report: Report) -> None:
    for message in report.errors:
        print(f"错误：{message}")
    for message in report.notices:
        print(f"提示：{message}")
    print("检查结论：" + ("未通过，修复后再归档" if report.errors else "通过，可以归档到 ONES"))


@dataclass
class Upload:
    file: Path
    caption: str


@dataclass
class Page:
    title: str
    parent: str
    body: str
    uploads: list[Upload] = field(default_factory=list)


def md_escape(text: str) -> str:
    return re.sub(r"([\\`*_\[\]<>])", r"\\\1", text)


def export_body(path: Path) -> tuple[list[str], list[Upload]]:
    text = strip_comments(path.read_text(encoding="utf-8"))
    uploads: dict[Path, Upload] = {}
    lines = []
    for line in text.split("\n"):
        image = IMAGE_LINE_RE.match(line)
        if image and is_local(unquote(image.group(2))):
            target = (path.parent / unquote(image.group(2))).resolve()
            alt = image.group(1).strip() or target.stem
            caption = md_escape(alt if FIGURE_RE.match(alt) else f"图：{alt}（{target.name}）")
            uploads[target] = Upload(target, caption)
            lines.append(caption)
            continue
        lines.append(line)
    tokens = MD.parse("\n".join(lines))
    drop = set()
    for token in tokens:
        if token.type == "heading_open" and token.tag == "h1":
            drop.update(range(*token.map))
    heads = [(token.map[0], int(token.tag[1])) for token in tokens if token.type == "heading_open" and token.tag in ("h2", "h3")]
    starts = {start for start, _ in heads}
    for index, (start, level) in enumerate(heads):
        stop = next((other for other, depth in heads[index + 1:] if depth <= level), len(lines))
        if not has_content("\n".join(line for number, line in enumerate(lines[start + 1:stop], start + 1) if number not in starts)):
            drop.update(range(start, stop))
    kept: list[str] = []
    for number, line in enumerate(lines):
        if number in drop or (not line.strip() and (not kept or not kept[-1].strip())):
            continue
        kept.append(line)
    while kept and not kept[-1].strip():
        kept.pop()
    return kept, list(uploads.values())


def callout(text: str) -> list[str]:
    return ['<callout type="info">', text, "</callout>", ""]


def doc_page(workitem_dir: Path, meta: dict, path: Path, title: str, parent: str) -> Page:
    body, uploads = export_body(path)
    source = f"{workitem_dir.relative_to(workspace_of(workitem_dir)).as_posix()}/{path.relative_to(workitem_dir).as_posix()}"
    info = [f"工作类型：{TYPES[meta['type']]}", f"本地来源：`{source}`"]
    if meta.get("ones_key"):
        info.insert(0, f"对应工作项 [{meta['ones_key']}]({meta.get('ones_url') or ''})")
    lines = [f"# {title}", "", *callout(f"原作者：{meta['owner']}　原创建时间：{today()}"), *callout("；".join(info) + "。"), *body, ""]
    return Page(title, parent, "\n".join(lines), uploads)


def build_pages(workitem_dir: Path, meta: dict, ones_root: str, stage: str | None = None) -> list[Page]:
    kind = meta["type"]
    pages: list[Page] = []
    records = troubleshooting_records(workitem_dir) if stage in (None, TROUBLESHOOTING_STAGE) else []
    if kind == "troubleshoot":
        parent = (
            f"ONES 工作项 {meta['ones_key']} 的工作项页下的「{TROUBLESHOOTING_CONTAINER}」（没有时在该工作项页下新建）"
            if meta.get("ones_key")
            else f"「{ones_root} / {meta['sprint']} / 版本级文档 / {TROUBLESHOOTING_CONTAINER}」"
        )
        return [doc_page(workitem_dir, meta, path, h1_of(strip_comments(path.read_text(encoding="utf-8"))), parent) for path in records]
    prefix = f"{meta['ones_key']} {meta['title']}"
    workitem_title = f"{meta['ones_key']} - {meta['title']}"
    rows = [
        ("迭代", meta["sprint"]),
        ("ONES 工作项", f"[{meta['ones_key']}]({meta['ones_url']})"),
        ("工作类型", TYPES[kind]),
        ("负责人", meta["owner"]),
        ("涉及仓库", "、".join(meta.get("repos") or [meta["repo"]])),
        ("代码审计", "进行" if audit_enabled(workitem_dir, meta) else "跳过（用户未选择）"),
    ]
    body = [f"# {workitem_title}", "", "本页是该工作项的研发文档入口，各阶段总结在子页面中。", "", "| 项目 | 内容 |", "|---|---|", *[f"| {k} | {v} |" for k, v in rows], ""]
    pages.append(Page(workitem_title, f"「{ones_root} / {meta['sprint']}」迭代页面", "\n".join(body)))
    under_workitem = f"工作项页「{workitem_title}」"
    containers: set[str] = set()
    for doc in stage_docs(workitem_dir, meta, stage):
        if skip_lld(workitem_dir, doc, stage):
            continue
        parent = under_workitem
        if doc.container:
            if doc.container not in containers:
                pages.append(Page(doc.container, under_workitem, f"# {doc.container}\n\n{CONTAINER_BODY}\n"))
                containers.add(doc.container)
            parent = f"{under_workitem}下的「{doc.container}」"
        pages.append(doc_page(workitem_dir, meta, workitem_dir / doc.file, f"{prefix} · {doc.title}", parent))
    if records:
        pages.append(Page(TROUBLESHOOTING_CONTAINER, under_workitem, f"# {TROUBLESHOOTING_CONTAINER}\n\n{CONTAINER_BODY}\n"))
        parent = f"{under_workitem}下的「{TROUBLESHOOTING_CONTAINER}」"
        for path in records:
            pages.append(doc_page(workitem_dir, meta, path, h1_of(strip_comments(path.read_text(encoding="utf-8"))), parent))
    return pages


def upload_line(upload: Upload) -> str:
    return f"`{upload.file}`：kind=image，placement=before，block_id=正文中文字为「{upload.caption}」的段落"


def command_export(args) -> int:
    workitem_dir = Path(args.workitem).resolve()
    meta, profile, report = check_workitem(workitem_dir, args.stage)
    if not profile.meta.get("ones_root"):
        report.error(f"项目配置没有 ones_root，无法确定 ONES 页面位置。修复：在 {profile.path or f'工作区根目录的 {PROFILE_DIR}/{PROFILE_FILE}'} 中填写，用 vdh profile 检查")
    if report.errors:
        print_report(report)
        return 1
    pages = build_pages(workitem_dir, meta, profile.meta["ones_root"], args.stage)
    out = workitem_dir / EXPORT_DIR
    if out.is_dir():
        shutil.rmtree(out)
    out.mkdir()
    scope = f"阶段 {args.stage}" if args.stage else "全部文档"
    consent = (
        "项目配置已预先授权（ones_archive: auto）：直接发布，只新建或更新下列本工作项的页面，发布后告诉用户页面链接。"
        if profile.auto_archive
        else "发布前把下列页面告诉用户，取得同意后再发布。"
    )
    plan = [f"# ONES 归档计划：{meta['title']}（{scope}）", "", consent, "", "按顺序处理。同名页面已存在时在原页面上更新，不重复新建；正文文件内容原样作为页面正文。", ""]
    for number, page in enumerate(pages, 1):
        body_file = out / f"{number:02d}.md"
        body_file.write_text(page.body, encoding="utf-8")
        plan += [f"## {number}. {page.title}", "", f"- 父页面：{page.parent}", f"- 正文：`{body_file}`"]
        if page.uploads:
            plan.append("- 页面发布后用 wiki_upload_file 插入图片：")
            plan += [f"  - {upload_line(upload)}" for upload in page.uploads]
        plan.append("")
    if meta.get("ones_key"):
        plan += ["## 最后", "", f"用 post_issue_comment 在 {meta['ones_key']} 下发一条评论，逐行写明本次新建或更新的「《页面标题》：链接」。", ""]
    (out / "plan.md").write_text("\n".join(plan), encoding="utf-8")
    for message in report.notices:
        print(f"提示：{message}")
    print("\n".join(plan))
    return 0


def command_check(args) -> int:
    _, _, report = check_workitem(Path(args.workitem).resolve(), args.stage)
    print_report(report)
    return 1 if report.errors else 0


def command_profile(args) -> int:
    if args.init:
        target = Path(args.init).resolve() / PROFILE_DIR / PROFILE_FILE
        if target.exists():
            raise SystemExit(f"项目配置已存在：{target}")
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(PROFILE_TEMPLATE, target)
        print(f"已创建 {target}，按注释填写后运行 vdh profile 检查")
        return 0
    start = Path(args.path).resolve()
    profile = load_profile(start)
    if profile.path is None:
        print(f"未找到项目配置：从 {start} 向上查找 {PROFILE_DIR}/{PROFILE_FILE}，再查找 ~/{PROFILE_DIR}/{PROFILE_FILE}。修复：vdh profile --init <工作区根目录>")
        return 1
    errors = check_profile(profile)
    print(f"项目配置：{profile.path}（{profile.meta.get('project') or '未命名'}）")
    for message in errors:
        print(f"错误：{message}")
    print("检查结论：" + ("未通过，修复后再使用" if errors else "通过"))
    return 1 if errors else 0


def adopt_legacy(workitem_dir: Path) -> dict:
    ledger = workitem_dir / LEGACY_LEDGER
    if (workitem_dir / META).exists():
        raise SystemExit(f"{workitem_dir} 已经是新格式")
    if not ledger.is_file():
        raise SystemExit(f"{workitem_dir} 中没有旧格式的 {LEGACY_LEDGER}")
    old = json.loads(ledger.read_text(encoding="utf-8"))
    legacy = workitem_dir / LEGACY_DIR
    legacy.mkdir(exist_ok=True)
    for entry in sorted(workitem_dir.iterdir()):
        if entry.name not in (TROUBLESHOOTING_DIR, LEGACY_DIR):
            shutil.move(str(entry), str(legacy / entry.name))
    return {
        "title": old.get("title"),
        "ones_key": old.get("ones_key"),
        "ones_url": old.get("ones_url"),
        "sprint": old.get("sprint"),
        "owner": old.get("owner"),
        "repos": old.get("repos"),
    }


def adopt_target(old_dir: Path, repo_arg: str | None) -> tuple[Path, Path]:
    if not ((old_dir / META).is_file() or (old_dir / LEGACY_LEDGER).is_file()):
        raise SystemExit(f"{old_dir} 中没有 {META} 或旧格式的 {LEGACY_LEDGER}")
    if in_dir(old_dir, OLD_WORKITEMS_DIR):
        repo = old_dir.parents[2]
        workitem_dir = repo.parent / WORKITEMS_DIR / old_dir.name
        if workitem_dir.exists():
            raise SystemExit(f"工作项目录已存在：{workitem_dir}")
        return repo, workitem_dir
    if not in_dir(old_dir, WORKITEMS_DIR):
        raise SystemExit(f"{old_dir} 不是工作项目录：应位于 <主仓库>/{OLD_WORKITEMS_DIR.as_posix()}/ 或 <工作区>/{WORKITEMS_DIR.as_posix()}/ 中")
    if (old_dir / META).is_file():
        raise SystemExit(f"{old_dir} 已经是新格式")
    if not repo_arg:
        raise SystemExit("接管工作区中旧格式的工作项需要 --repo 指定主仓库")
    return Path(repo_arg).resolve(), old_dir


def move_workitem(old_dir: Path, workitem_dir: Path) -> None:
    if old_dir != workitem_dir:
        workitem_dir.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(old_dir), str(workitem_dir))


def command_new(args) -> int:
    legacy: dict = {}
    old_dir = Path(args.adopt).resolve() if args.adopt else None
    if old_dir:
        repo, workitem_dir = adopt_target(old_dir, args.repo)
    else:
        if not (args.repo and args.slug and args.title):
            raise SystemExit("新建工作项需要 --repo、--slug 与 --title；接管旧格式工作项用 --adopt <目录>")
        if not SLUG_RE.match(args.slug):
            raise SystemExit("--slug 只能包含小写字母、数字和连字符，例如 rag-share-scope")
        date = args.date or datetime.now().strftime("%Y%m%d")
        if not DATE_RE.match(date):
            raise SystemExit("--date 必须是 YYYYMMDD 格式")
        repo = Path(args.repo).resolve()
        workitem_dir = repo.parent / WORKITEMS_DIR / f"{date}-{args.slug}"
        if workitem_dir.exists():
            raise SystemExit(f"工作项目录已存在：{workitem_dir}")
    if not git_ok(repo, "rev-parse", "--git-dir"):
        raise SystemExit(f"{repo} 不是 git 仓库")
    problems = ignore_problems(repo.parent, workitem_dir)
    if problems:
        raise SystemExit(f"{problems[0]}。工作项只保存在本地、归档到 ONES")
    if old_dir and (old_dir / META).is_file():
        move_workitem(old_dir, workitem_dir)
        print(workitem_dir)
        print(f"  已从 {old_dir} 移到工作区的 {WORKITEMS_DIR.as_posix()}/，内容未改动")
        return 0
    if not args.type:
        raise SystemExit("缺少 --type：feature、bugfix 或 troubleshoot")
    profile = load_profile(repo)
    if args.ones and not profile.issue_matches(args.ones):
        raise SystemExit(f"--ones 不符合项目配置的工作项编号格式 {profile.issue_key}")
    repos = [name.strip() for name in args.repos.split(",") if name.strip()] if args.repos else None
    for name in repos or []:
        if not (repo.parent / name).is_dir():
            raise SystemExit(f"仓库 {name} 不在工作区 {repo.parent} 中")
    if old_dir:
        move_workitem(old_dir, workitem_dir)
        legacy = adopt_legacy(workitem_dir)
    title = args.title or legacy.get("title")
    if not title:
        raise SystemExit("缺少标题，用 --title 指定")
    meta = {
        "type": args.type,
        "title": title,
        "ones_key": args.ones or legacy.get("ones_key"),
        "ones_url": args.ones_url or legacy.get("ones_url"),
        "sprint": args.sprint or legacy.get("sprint"),
        "owner": args.by or legacy.get("owner") or git_out(repo, "config", "user.name").strip(),
        "repo": repo.name,
        "repos": repos or legacy.get("repos") or [repo.name],
        "created": today(),
    }
    if args.type != "troubleshoot":
        meta["audit"] = args.audit
    workitem_dir.mkdir(parents=True, exist_ok=True)
    created = []
    targets = {NOTES: "notes.md", **{doc.file: doc.template for doc in DOCS[args.type] if args.audit or doc.file != AUDIT_DOC}}
    if args.type == "troubleshoot":
        slug = workitem_dir.name.split("-", 1)[1] if DATE_RE.match(workitem_dir.name.split("-", 1)[0]) else workitem_dir.name
        targets[f"{TROUBLESHOOTING_DIR}/{slug}.md"] = "troubleshooting.md"
    for target, source in targets.items():
        path = workitem_dir / target
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(template_text(source, title), encoding="utf-8")
            created.append(target)
    (workitem_dir / META).write_text(yaml.safe_dump(meta, allow_unicode=True, sort_keys=False), encoding="utf-8")
    print(workitem_dir)
    print(f"  类型：{TYPES[args.type]}；文件：{META}、{'、'.join(created)}")
    if args.type != "troubleshoot":
        print("  代码审计：" + ("进行" if args.audit else "跳过（默认）；用户要求审计时运行 vdh audit <工作项目录>"))
    if legacy:
        print(f"  旧格式的文件已移到 {LEGACY_DIR}/，按新模板整理总结时参考，不归档")
    return 0


def command_audit(args) -> int:
    workitem_dir = Path(args.workitem).resolve()
    meta = load_meta(workitem_dir)
    if meta["type"] == "troubleshoot":
        raise SystemExit("问题定位不做代码审计")
    meta["audit"] = True
    created = []
    if meta["type"] == "feature" and not (workitem_dir / AUDIT_DOC).exists():
        (workitem_dir / AUDIT_DOC).write_text(template_text(AUDIT_DOC, meta["title"]), encoding="utf-8")
        created.append(AUDIT_DOC)
    (workitem_dir / META).write_text(yaml.safe_dump(meta, allow_unicode=True, sort_keys=False), encoding="utf-8")
    where = "、".join(created) if created else ("record.md 的「5 代码审计」" if meta["type"] == "bugfix" else AUDIT_DOC)
    print(f"{workitem_dir}：已选择代码审计，审计结果写在 {where}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="vdh", description="研发工作项：建目录、归档前检查、生成 ONES 页面正文、检查项目配置")
    sub = parser.add_subparsers(dest="command", required=True)
    new = sub.add_parser("new", help=f"按工作类型在工作区的 {WORKITEMS_DIR.as_posix()}/ 下创建工作项目录与模板；--adopt 接管旧位置或旧格式的工作项")
    new.add_argument("--type", choices=list(TYPES), help="feature 需求开发、bugfix 缺陷修复、troubleshoot 问题定位；--adopt 新格式的工作项时不需要")
    new.add_argument("--repo", help="主仓库路径，工作项建在它所在工作区的 .vdh/workitems/ 下")
    new.add_argument("--slug", help="英文短名，例如 rag-share-scope")
    new.add_argument("--title", help="标题：需求与缺陷用 ONES 工作项标题，问题定位用「模块 现象」")
    new.add_argument("--ones", help="ONES 工作项编号，格式见项目配置的 issue_key")
    new.add_argument("--ones-url", help="ONES 工作项链接")
    new.add_argument("--sprint", help="迭代名称，与 ONES 迭代页面标题一致")
    new.add_argument("--repos", help="涉及的仓库，逗号分隔，默认只有主仓库")
    new.add_argument("--by", help="负责人「姓名（账号）」，默认取 git config user.name")
    new.add_argument("--date", help="目录日期 YYYYMMDD，默认今天")
    new.add_argument("--adopt", metavar="DIR", help=f"接管旧工作项：<主仓库>/{OLD_WORKITEMS_DIR.as_posix()}/ 下的目录移到工作区的 {WORKITEMS_DIR.as_posix()}/；旧格式（含 workitem.json）的旧文件再移到 legacy/")
    new.add_argument("--audit", action="store_true", help="选择做代码审计（默认跳过）；需求开发同时创建 05-audit.md")
    new.set_defaults(func=command_new)
    stage_help = "只处理一个阶段：01 需求 PRD、02 方案设计（概要设计，以及已经动笔的详细设计）、03 开发管理、04 测试验收、05 代码审计（需求开发；选择了代码审计时），06 问题定位记录；省略时处理全部文档"
    check = sub.add_parser("check", help="归档前检查：章节、Checklist 与依据、图片引用、密钥与 git 忽略")
    check.add_argument("workitem")
    check.add_argument("--stage", choices=STAGE_CHOICES, help=stage_help)
    check.set_defaults(func=command_check)
    export = sub.add_parser("export", help="检查通过后生成 ONES 页面正文与归档计划（.ones/plan.md）")
    export.add_argument("workitem")
    export.add_argument("--stage", choices=STAGE_CHOICES, help=stage_help)
    export.set_defaults(func=command_export)
    audit = sub.add_parser("audit", help="用户选择做代码审计时运行：workitem.yaml 写入 audit: true，需求开发创建 05-audit.md")
    audit.add_argument("workitem")
    audit.set_defaults(func=command_audit)
    profile = sub.add_parser("profile", help="显示并检查正在使用的项目配置；--init 从模板创建")
    profile.add_argument("--path", default=".", help="从此目录向上查找 .vdh/profile.md，默认当前目录")
    profile.add_argument("--init", metavar="DIR", help="在 DIR/.vdh/profile.md 创建项目配置模板，DIR 通常是工作区根目录")
    profile.set_defaults(func=command_profile)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
