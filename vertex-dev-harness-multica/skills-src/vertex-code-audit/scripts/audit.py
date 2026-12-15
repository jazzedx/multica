# /// script
# requires-python = ">=3.10"
# dependencies = [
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
import tempfile
from dataclasses import dataclass, field
from datetime import datetime
from email.parser import HeaderParser
from fnmatch import fnmatchcase
from pathlib import Path

import yaml

PROFILE_DIR = ".vdh"
PROFILE_FILE = "profile.md"
PROFILE_ENV = "VDH_PROFILE"
FRONTMATTER_RE = re.compile(r"\A---\n(.*?)\n---\n?", re.S)

DEFAULT_LICENSES = {
    "allow": [
        "MIT", "MIT-0", "ISC", "0BSD", "BSD-2-Clause", "BSD-3-Clause", "BSD-3-Clause-Clear", "Apache-2.0", "Zlib",
        "BSD", "Unlicense", "CC0-1.0", "Python-2.0", "PSF-2.0", "BSL-1.0", "X11", "PostgreSQL", "BlueOak-1.0.0",
        "CC-BY-3.0", "CC-BY-4.0", "Unicode-DFS-2016", "Unicode-3.0", "HPND", "NCSA", "Public Domain",
    ],
    "review": [
        "LGPL-*", "MPL-*", "EPL-*", "CDDL-*", "CPL-*", "EUPL-*", "OSL-*", "CC-BY-SA-*", "CC-BY-ND-*", "OFL-*",
        "Artistic-*", "Ruby", "OpenSSL", "JSON", "Elastic-2.0", "* WITH Classpath-exception-2.0", "*-with-classpath-exception",
    ],
    "deny": ["GPL-*", "AGPL-*", "SSPL-*", "BUSL-*", "CC-BY-NC-*", "Commons-Clause"],
}
DEFAULT_AUDIT = {
    "block_severities": ["CRITICAL", "HIGH"],
    "internal_packages": [],
    "third_party_paths": ["**/vendor/**", "**/third_party/**", "**/third-party/**", "**/3rdparty/**", "**/*.min.js", "**/*.min.css"],
    "exclude_paths": ["docs/workitems/**", "**/dist/**", "**/build/**", "**/target/**", "**/node_modules/**", "**/*.lock", "**/package-lock.json", "**/pnpm-lock.yaml"],
    "autonomy_min": {"code": None, "dependency": None},
    "trivy_args": [],
}
TRIVY_CATEGORIES = {"forbidden": "deny", "restricted": "deny", "reciprocal": "review", "notice": "allow", "permissive": "allow", "unencumbered": "allow"}
TIER_RANK = {"allow": 0, "unknown": 1, "review": 2, "deny": 3}
TIER_LABEL = {"allow": "允许", "unknown": "未识别", "review": "需评审", "deny": "禁止"}
SEVERITIES = ("CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN")
CODE_SUFFIXES = {
    ".py", ".java", ".kt", ".kts", ".scala", ".groovy", ".go", ".rs", ".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp",
    ".cs", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".vue", ".svelte", ".css", ".scss", ".less", ".html",
    ".sql", ".sh", ".ps1", ".bat", ".rb", ".php", ".swift", ".m", ".mm", ".lua", ".dart",
}
LIST_LIMIT = 50
PYTHON_ECOSYSTEMS = {"uv", "pip", "poetry", "pipenv", "conda-environment"}
CLASSIFIER_LICENSES = {
    "MIT License": "MIT",
    "BSD License": "BSD",
    "Apache Software License": "Apache-2.0",
    "ISC License (ISCL)": "ISC",
    "Python Software Foundation License": "PSF-2.0",
    "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "The Unlicense (Unlicense)": "Unlicense",
    "Historical Permission Notice and Disclaimer (HPND)": "HPND",
    "GNU Lesser General Public License v2 (LGPLv2)": "LGPL-2.0",
    "GNU Lesser General Public License v2 or later (LGPLv2+)": "LGPL-2.0-or-later",
    "GNU Lesser General Public License v3 (LGPLv3)": "LGPL-3.0",
    "GNU Lesser General Public License v3 or later (LGPLv3+)": "LGPL-3.0-or-later",
    "GNU Library or Lesser General Public License (LGPL)": "LGPL",
    "GNU General Public License v2 (GPLv2)": "GPL-2.0",
    "GNU General Public License v2 or later (GPLv2+)": "GPL-2.0-or-later",
    "GNU General Public License v3 (GPLv3)": "GPL-3.0",
    "GNU General Public License v3 or later (GPLv3+)": "GPL-3.0-or-later",
    "GNU General Public License (GPL)": "GPL",
    "GNU Affero General Public License v3": "AGPL-3.0",
    "GNU Affero General Public License v3 or later (AGPLv3+)": "AGPL-3.0-or-later",
}


def load_audit(start: Path, explicit: str | None) -> tuple[Path | None, dict]:
    path = Path(explicit).resolve() if explicit else None
    if path is None and os.environ.get(PROFILE_ENV):
        path = Path(os.environ[PROFILE_ENV]).expanduser().resolve()
    if path is None:
        candidates = [directory / PROFILE_DIR / PROFILE_FILE for directory in [start, *start.parents]] + [Path.home() / PROFILE_DIR / PROFILE_FILE]
        path = next((candidate for candidate in candidates if candidate.is_file()), None)
    audit = {key: (dict(value) if isinstance(value, dict) else list(value)) for key, value in DEFAULT_AUDIT.items()}
    audit["licenses"] = {tier: list(patterns) for tier, patterns in DEFAULT_LICENSES.items()}
    if path is None:
        return None, audit
    match = FRONTMATTER_RE.match(path.read_text(encoding="utf-8").replace("\r\n", "\n"))
    meta = (yaml.safe_load(match.group(1)) or {}) if match else {}
    configured = meta.get("audit") or {}
    for key, value in configured.items():
        if key == "licenses":
            audit["licenses"].update({tier: list(patterns) for tier, patterns in (value or {}).items()})
        elif key == "autonomy_min":
            audit["autonomy_min"].update(value or {})
        elif value is not None:
            audit[key] = value
    return path, audit


def glob_regex(pattern: str) -> re.Pattern:
    out, index = [], 0
    while index < len(pattern):
        if pattern.startswith("**/", index):
            out.append("(?:.*/)?")
            index += 3
        elif pattern.startswith("/**", index) and index + 3 == len(pattern):
            out.append("(?:/.*)?")
            index += 3
        elif pattern.startswith("**", index):
            out.append(".*")
            index += 2
        elif pattern[index] == "*":
            out.append("[^/]*")
            index += 1
        elif pattern[index] == "?":
            out.append("[^/]")
            index += 1
        else:
            out.append(re.escape(pattern[index]))
            index += 1
    return re.compile("^" + "".join(out) + "$")


def path_matches(path: str, patterns: list[str]) -> bool:
    return any(glob_regex(pattern).match(path) for pattern in patterns)


def license_tier(name: str, licenses: dict, category: str | None = None) -> str:
    lowered = name.strip().lower()
    best: tuple[int, int, str] | None = None
    for tier, patterns in licenses.items():
        for pattern in patterns:
            if fnmatchcase(lowered, pattern.lower()):
                specificity = len(pattern.replace("*", "").replace("?", "")) + (1000 if pattern.lower() == lowered else 0)
                candidate = (specificity, TIER_RANK[tier], tier)
                best = max(best, candidate) if best else candidate
    if best:
        return best[2]
    return TRIVY_CATEGORIES.get((category or "").lower(), "unknown")


def expression_tier(expression: str, licenses: dict, category: str | None = None) -> str:
    cleaned = expression.replace("(", " ").replace(")", " ").strip()
    alternatives = [part for part in re.split(r"\s+OR\s+", cleaned, flags=re.I) if part.strip()]
    tiers = []
    for alternative in alternatives:
        parts = [part for part in re.split(r"\s+AND\s+", alternative, flags=re.I) if part.strip()]
        tiers.append(max((license_tier(part, licenses, category) for part in parts), key=TIER_RANK.get))
    return min(tiers, key=TIER_RANK.get) if tiers else "unknown"


@dataclass
class Package:
    ecosystem: str
    name: str
    version: str
    licenses: set[str] = field(default_factory=set)
    categories: dict[str, str] = field(default_factory=dict)
    targets: set[str] = field(default_factory=set)
    relationship: str = ""

    @property
    def key(self) -> tuple[str, str, str]:
        return (self.ecosystem, self.name, self.version)


@dataclass
class Scan:
    packages: dict[tuple[str, str, str], Package]
    vulnerabilities: dict[tuple[str, str, str], dict]
    secrets: dict[tuple[str, str], dict]
    loose_licenses: dict[str, list[str]]


def parse_trivy(path: Path) -> Scan:
    data = json.loads(path.read_text(encoding="utf-8"))
    packages: dict[tuple[str, str, str], Package] = {}
    categories: dict[tuple[str, str], str] = {}
    vulnerabilities: dict[tuple[str, str, str], dict] = {}
    secrets: dict[tuple[str, str], dict] = {}
    loose: dict[str, list[str]] = {}
    for result in data.get("Results") or []:
        target = result.get("Target", "")
        for item in result.get("Packages") or []:
            if item.get("Relationship") in ("root", "workspace"):
                continue
            package = Package(result.get("Type", ""), item.get("Name", ""), item.get("Version", ""), relationship=item.get("Relationship", ""))
            package = packages.setdefault(package.key, package)
            package.licenses.update(item.get("Licenses") or [])
            package.targets.add(target)
        for item in result.get("Licenses") or []:
            if result.get("Class") == "license-file":
                loose.setdefault(item.get("FilePath") or target, []).append(item.get("Name", ""))
            elif item.get("PkgName"):
                categories[(item["PkgName"], item.get("Name", ""))] = item.get("Category", "")
        for item in result.get("Vulnerabilities") or []:
            key = (item.get("VulnerabilityID", ""), item.get("PkgName", ""), item.get("InstalledVersion", ""))
            vulnerabilities.setdefault(key, item)
        for item in result.get("Secrets") or []:
            secrets.setdefault((target, item.get("RuleID", "")), {**item, "Target": target})
    for package in packages.values():
        package.categories = {name: categories.get((package.name, name), "") for name in package.licenses}
    return Scan(packages, vulnerabilities, secrets, loose)


def python_name(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def metadata_license(metadata: Path) -> str | None:
    message = HeaderParser().parsestr(metadata.read_text(encoding="utf-8", errors="replace"))
    if message.get("License-Expression"):
        return message["License-Expression"].strip()
    declared = (message.get("License") or "").strip()
    if declared and "\n" not in declared and len(declared) <= 80 and declared.upper() != "UNKNOWN":
        return declared
    found = [CLASSIFIER_LICENSES.get(item.rsplit("::", 1)[-1].strip()) for item in message.get_all("Classifier") or [] if item.startswith("License ::")]
    found = [name for name in found if name]
    return " OR ".join(dict.fromkeys(found)) if found else None


def python_environment_licenses(repo: Path) -> dict[str, str]:
    licenses = {}
    for environment in [repo / ".venv", repo / "venv", *repo.glob("*/.venv")]:
        for metadata in [*environment.glob("lib/python*/site-packages/*.dist-info/METADATA"), *environment.glob("Lib/site-packages/*.dist-info/METADATA")]:
            name = metadata.parent.name.removesuffix(".dist-info").rsplit("-", 1)[0]
            declared = metadata_license(metadata)
            if declared:
                licenses.setdefault(python_name(name), declared)
    return licenses


def fill_python_licenses(scan: Scan, repo: Path) -> int:
    missing = [package for package in scan.packages.values() if package.ecosystem in PYTHON_ECOSYSTEMS and not package.licenses]
    if not missing:
        return 0
    known = python_environment_licenses(repo)
    filled = 0
    for package in missing:
        declared = known.get(python_name(package.name))
        if declared:
            package.licenses.add(declared)
            filled += 1
    return filled


def package_tiers(package: Package, licenses: dict) -> tuple[str, str]:
    if not package.licenses:
        return "unknown", "unknown"
    tiers = [expression_tier(name, licenses, package.categories.get(name)) for name in package.licenses]
    return min(tiers, key=TIER_RANK.get), max(tiers, key=TIER_RANK.get)


def count_lines(path: Path) -> int:
    return sum(1 for line in path.read_bytes().decode("utf-8", errors="ignore").splitlines() if line.strip())


def committable_files(repo: Path) -> list[str]:
    listed = subprocess.run(["git", "-C", str(repo), "ls-files", "-z", "--cached", "--others", "--exclude-standard"], capture_output=True, check=True)
    return sorted(set(filter(None, listed.stdout.decode("utf-8", errors="replace").split("\0"))))


def code_autonomy(repo: Path, files: list[str], audit: dict, loose: dict[str, list[str]]) -> tuple[int, int, list[tuple[str, int, str]]]:
    own = third = 0
    third_files = []
    for rel in files:
        path = repo / rel
        if Path(rel).suffix.lower() not in CODE_SUFFIXES or path_matches(rel, audit["exclude_paths"]) or path.is_symlink() or not path.is_file():
            continue
        lines = count_lines(path)
        if path_matches(rel, audit["third_party_paths"]):
            reason = "三方目录规则"
        elif rel in loose:
            reason = "文件中有许可证声明：" + "、".join(sorted(set(loose[rel])))
        else:
            own += lines
            continue
        third += lines
        third_files.append((rel, lines, reason))
    return own, third, third_files


def percent(part: int, whole: int) -> float | None:
    return round(part * 100 / whole, 1) if whole else None


def judge(rate: float | None, minimum) -> str:
    if rate is None:
        return "不涉及"
    if minimum is None:
        return "只度量"
    return "达标" if rate >= minimum else "未达标"


def cell(text) -> str:
    return str(text).replace("|", "\\|").replace("\n", " ")


def summarize(repo: Path, current: Path, baseline: Path | None, profile: Path | None, audit: dict, command: str) -> tuple[str, int]:
    scan = parse_trivy(current)
    filled = fill_python_licenses(scan, repo)
    base = parse_trivy(baseline) if baseline else None

    def is_new(kind: str, key) -> str:
        if base is None:
            return "未对比"
        return "是" if key not in getattr(base, kind) else "否"

    blocking = []
    licenses = audit["licenses"]
    risky = []
    tiers = {tier: 0 for tier in TIER_RANK}
    for package in sorted(scan.packages.values(), key=lambda item: item.key):
        tier, strictest = package_tiers(package, licenses)
        tiers[tier] += 1
        if tier != "allow" or strictest in ("review", "deny"):
            new = is_new("packages", package.key)
            label = TIER_LABEL[tier] + (f"（多许可，含{TIER_LABEL[strictest]}级别，按最宽松判定）" if strictest != tier else "")
            risky.append((package, tier, label, new))
            if tier == "deny" and new != "否":
                blocking.append(f"禁止的许可证：{package.name} {package.version}（{'、'.join(sorted(package.licenses)) or '未声明'}）")
    risky.sort(key=lambda item: (-TIER_RANK[item[1]], item[2] == TIER_LABEL[item[1]], item[0].name))

    vulns = []
    for key, item in scan.vulnerabilities.items():
        severity = (item.get("Severity") or "UNKNOWN").upper()
        new = is_new("vulnerabilities", key)
        vulns.append((severity, key, item, new))
        if severity in audit["block_severities"] and new != "否":
            blocking.append(f"{severity} 漏洞：{key[0]}（{key[1]} {key[2]}）")
    vulns.sort(key=lambda entry: (SEVERITIES.index(entry[0]) if entry[0] in SEVERITIES else len(SEVERITIES), entry[3] != "是", entry[1]))
    severity_count = {severity: sum(1 for entry in vulns if entry[0] == severity) for severity in SEVERITIES}

    files = committable_files(repo)
    tracked = set(files)
    secrets = []
    for key, item in sorted(scan.secrets.items()):
        if item["Target"] not in tracked:
            continue
        new = is_new("secrets", key)
        secrets.append((item, new))
        if new != "否":
            blocking.append(f"疑似密钥：{item['Target']}:{item.get('StartLine', '')}（{item.get('RuleID', '')}）")

    own, third, third_files = code_autonomy(repo, files, audit, scan.loose_licenses)
    code_rate = percent(own, own + third)
    internal = sum(1 for package in scan.packages.values() if any(fnmatchcase(package.name.lower(), pattern.lower()) for pattern in audit["internal_packages"]))
    total = len(scan.packages)
    dependency_rate = percent(internal, total)
    minimum = audit["autonomy_min"]
    code_judgement = judge(code_rate, minimum.get("code"))
    dependency_judgement = judge(dependency_rate, minimum.get("dependency"))
    if code_judgement == "未达标":
        blocking.append(f"代码行口径自主可控率 {code_rate}% 低于阈值 {minimum['code']}%")
    if dependency_judgement == "未达标":
        blocking.append(f"依赖组件口径自主可控率 {dependency_rate}% 低于阈值 {minimum['dependency']}%")

    rate = lambda value: "—" if value is None else f"{value}%"
    lines = [
        "# 审计扫描摘要",
        "",
        f"命令：{command}  目录：{repo}  时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}",
        "",
        f"- 项目配置：{profile or '未找到，使用默认策略'}",
        f"- 扫描结果：{current}" + (f"；对比基线：{baseline}" if baseline else "；没有基线，全部按本次新增判断阻断"),
        *([f"- 许可证补充：{filled} 个 Python 组件的许可证取自本机虚拟环境的包元数据"] if filled else []),
        f"- 阻断项：{len(blocking)}",
        "",
        "## 汇总",
        "",
        "| 项目 | 数量 |",
        "|---|---|",
        f"| 依赖组件 | {total} |",
        *[f"| 许可证：{TIER_LABEL[tier]} | {tiers[tier]} |" for tier in ("deny", "review", "unknown", "allow")],
        *[f"| 漏洞：{severity} | {severity_count[severity]} |" for severity in SEVERITIES],
        f"| 疑似密钥 | {len(secrets)} |",
        "",
        "## 阻断项",
        "",
        *([f"- {item}" for item in blocking[:LIST_LIMIT]] or ["无"]),
        *([f"- 另有 {len(blocking) - LIST_LIMIT} 项，见下方各表"] if len(blocking) > LIST_LIMIT else []),
        "",
        "## 代码自主可控率",
        "",
        "| 口径 | 自研 | 三方 | 自主可控率 | 阈值 | 结论 |",
        "|---|---|---|---|---|---|",
        f"| 代码行 | {own} 行 | {third} 行 | {rate(code_rate)} | {rate(minimum.get('code'))} | {code_judgement} |",
        f"| 依赖组件 | {internal} 个 | {total - internal} 个 | {rate(dependency_rate)} | {rate(minimum.get('dependency'))} | {dependency_judgement} |",
        "",
        "代码行只统计会被提交的源码文件（git 已跟踪与未被忽略的新文件）的非空行，排除 exclude_paths；三方源码按 third_party_paths 与文件中的许可证声明判定。依赖组件按 internal_packages 判定自研。疑似密钥同样只看会被提交的文件。",
        "",
    ]

    def table(title: str, headers: list[str], rows: list[list], note: str = "") -> None:
        lines.extend([f"## {title}", ""])
        if not rows:
            lines.extend(["无", ""])
            return
        lines.extend(["| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)])
        lines.extend("| " + " | ".join(cell(value) for value in row) + " |" for row in rows[:LIST_LIMIT])
        lines.append("")
        if len(rows) > LIST_LIMIT:
            lines.extend([f"另有 {len(rows) - LIST_LIMIT} 条未列出，完整内容见扫描结果。", ""])
        if note:
            lines.extend([note, ""])

    table("许可证需关注的组件", ["组件", "版本", "生态", "许可证", "级别", "本次新增", "来源"], [
        [package.name, package.version, package.ecosystem, "、".join(sorted(package.licenses)) or "未声明", label, new, "、".join(sorted(package.targets))]
        for package, _, label, new in risky
    ], "未识别：扫描结果中没有许可证信息，需要到组件主页或源码确认。多许可：组件声明了多个可选许可证，确认可以选用其中最宽松的一个。")
    table("仓库内的三方源码", ["文件", "行数", "依据"], [[rel, count, reason] for rel, count, reason in sorted(third_files)])
    table("依赖漏洞", ["编号", "级别", "组件", "当前版本", "修复版本", "本次新增", "标题"], [
        [key[0], severity, key[1], key[2], item.get("FixedVersion") or "无", new, item.get("Title") or ""]
        for severity, key, item, new in vulns
    ])
    table("疑似密钥", ["文件", "行", "规则", "本次新增"], [
        [item["Target"], item.get("StartLine", ""), item.get("RuleID", ""), new] for item, new in secrets
    ], "只列位置，不写密钥内容。确认是误报时在报告中说明依据。")
    return "\n".join(lines).rstrip() + "\n", len(blocking)


def git(repo: Path, *args: str) -> None:
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} 失败：{result.stderr.strip()}")


def run_trivy(trivy: str, target: Path, output: Path, audit: dict) -> None:
    command = [
        trivy, "fs", "--quiet", "--scanners", "vuln,secret,license", "--license-full", "--list-all-pkgs",
        "--skip-dirs", "**/docs/workitems", "--format", "json", "--output", str(output), *audit["trivy_args"], str(target),
    ]
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        raise SystemExit(f"Trivy 扫描失败（{' '.join(command)}）：\n{result.stderr.strip()}")


def default_base(repo: Path) -> str | None:
    for ref in ("origin/main", "main", "origin/master", "master"):
        result = subprocess.run(["git", "-C", str(repo), "merge-base", "HEAD", ref], capture_output=True, text=True)
        if result.returncode == 0:
            return result.stdout.strip()
    return None


def command_scan(args) -> int:
    trivy = shutil.which("trivy")
    if not trivy:
        raise SystemExit("没有找到 trivy。安装方法见 vertex-code-audit 的 references/tools.md，例如：\n"
                         "  curl -sfL https://raw.githubusercontent.com/aquasecurity/trivy/main/contrib/install.sh | sh -s -- -b ~/.local/bin")
    repo = Path(args.repo).resolve()
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    profile, audit = load_audit(repo, args.profile)
    current = out / "audit-trivy.json"
    run_trivy(trivy, repo, current, audit)
    subprocess.run([trivy, "convert", "--quiet", "--format", "cyclonedx", "--output", str(out / "audit-sbom.cdx.json"), str(current)], capture_output=True)
    baseline = None
    base = None if args.no_base else (args.base or default_base(repo))
    if base:
        holder = Path(tempfile.mkdtemp(prefix="audit-base-"))
        worktree = holder / "base"
        toplevel = Path(subprocess.run(["git", "-C", str(repo), "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True).stdout.strip())
        git(repo, "worktree", "add", "--detach", str(worktree), base)
        try:
            baseline = out / "audit-trivy-base.json"
            run_trivy(trivy, worktree / repo.relative_to(toplevel.resolve()), baseline, audit)
        finally:
            git(repo, "worktree", "remove", "--force", str(worktree))
            holder.rmdir()
    elif not args.no_base:
        print("没有找到 main 或 master，无法确定基线，全部问题按本次新增判断；可以用 --base 指定", file=sys.stderr)
    command = " ".join(["audit.py scan", str(repo), "--out", str(out), *(["--base", base] if base else ["--no-base"])])
    text, blocking = summarize(repo, current, baseline, profile, audit, command)
    (out / "audit-summary.md").write_text(text, encoding="utf-8")
    print(text)
    print(f"已保存：{out / 'audit-summary.md'}；阻断项 {blocking} 个")
    return 0


def command_summarize(args) -> int:
    repo = Path(args.repo).resolve()
    profile, audit = load_audit(repo, args.profile)
    baseline = Path(args.baseline).resolve() if args.baseline else None
    command = " ".join(["audit.py summarize", args.report, "--repo", str(repo), *(["--baseline", args.baseline] if args.baseline else [])])
    text, blocking = summarize(repo, Path(args.report).resolve(), baseline, profile, audit, command)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
    print(text)
    print(f"阻断项 {blocking} 个")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="audit", description="代码审计扫描：依赖与许可证、漏洞、疑似密钥、代码自主可控率")
    sub = parser.add_subparsers(dest="command", required=True)
    scan = sub.add_parser("scan", help="用 Trivy 扫描仓库并生成摘要，结果保存到 --out 目录")
    scan.add_argument("repo", help="仓库路径")
    scan.add_argument("--out", required=True, help="扫描结果目录，放在工作项目录之外的临时目录，例如 /tmp/vdh-audit/<工作项短名>；结论与关键数据写进审计报告")
    baseline = scan.add_mutually_exclusive_group()
    baseline.add_argument("--base", help="对比基线的 git 引用，用来区分本次新增与存量问题；默认取当前分支与 main（或 master）的合并基点")
    baseline.add_argument("--no-base", action="store_true", help="不扫描基线，全部问题按本次新增判断")
    scan.add_argument("--profile", help="项目配置路径，默认从仓库向上查找 .vdh/profile.md")
    scan.set_defaults(func=command_scan)
    summary = sub.add_parser("summarize", help="根据已有的 Trivy JSON 结果生成摘要")
    summary.add_argument("report", help="trivy fs --format json --list-all-pkgs 的输出文件")
    summary.add_argument("--repo", required=True, help="被扫描的仓库路径，用于统计代码行")
    summary.add_argument("--baseline", help="基线的 Trivy JSON 结果")
    summary.add_argument("--profile", help="项目配置路径")
    summary.add_argument("--out", help="摘要输出文件")
    summary.set_defaults(func=command_summarize)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
