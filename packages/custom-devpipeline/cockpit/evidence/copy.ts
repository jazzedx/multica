import type { EvidenceKey, EvidenceMissing } from "./candidate-model";
import type { TraceKey } from "./trace-model";

/**
 * Evidence panel copy. Chinese constants on purpose: the customization rules
 * keep fork UI out of the i18n namespaces, and this package's lint rule only
 * allows text through constants like these (`{EVIDENCE_COPY.x}`), never as JSX
 * text. The wording states what the platform can and cannot see — a reader who
 * is told "PR head SHA" must not go looking for a merge commit.
 */
export const EVIDENCE_COPY = {
  title: "最新可验收版本",
  loading: "正在读取这个任务的运行记录、产物与环境",
  loadError: "部分记录读取失败，下面只显示已读到的部分",
  empty: "在左侧选择一个任务，查看它的候选版本与证据链",
  noCandidate: "这个任务还没进入「候选构建与隔离回归」列，尚无可验收的候选版本",
  issue: "关联任务",
  pullRequest: "关联 PR",
  noPullRequest: "未关联 PR",
  codeVersion: "代码版本（PR head SHA）",
  noCodeVersion: "关联 PR 没有记录 head SHA",
  branch: "分支",
  noBranch: "PR 没有记录分支",
  buildRun: "构建记录（该任务最近一次已完成的运行）",
  noBuildRun: "这个任务没有已完成的运行记录",
  environment: "部署环境",
  noEnvironment: "没有环境记录",
  environmentStates: {
    starting: "启动中",
    running: "运行中",
    exited: "已退出",
    stopped: "已停止",
    unreachable: "已失联",
  } satisfies Record<string, string>,
  unknownEnvironmentState: "状态未知",
  shaNote: "平台没有 merge commit SHA 字段，这里显示的是该 PR 的 head SHA",
  stale: "候选构建开始之后 PR 有新提交，旧候选已失效；证据一致性按当前数据重新计算",
  evidence: {
    title: "证据清单",
    missing: "未完成",
    accepted: "门禁已审批通过，任务已流转到后续列",
    items: {
      review: "独立审查",
      verification: "技术验证",
      versionLock: "代码版本锁定",
      regression: "隔离环境回归",
      acceptance: "人类 needs 验收",
    } satisfies Record<EvidenceKey, string>,
    missingReasons: {
      no_run: "该角色在这个任务上没有已完成的运行记录",
      roles_unread: "角色名单没有读到，无法判断该角色有没有运行记录",
      run_before_build: "该角色最近一次完成的运行早于候选构建开始，不能算这一版的证据",
      no_pull_request: "这个任务没有关联 PR",
      ambiguous_pull_request: "这个任务关联了多个 open PR，平台无法判断本次构建对应哪一个，未锁定版本",
      no_head_sha: "关联 PR 没有记录 head SHA",
      no_build_run: "这个任务没有已完成的运行记录可作为构建记录",
      head_moved: "候选构建开始之后 PR 有新提交",
      head_unconfirmed: "候选构建与 PR 最后一次更新在同一秒，平台无法确认构建用的是当前 head，未锁定版本",
      no_environment: "这个任务没有环境记录",
      environment_not_running: "环境当前不在运行状态，这次回归不算通过",
      not_reached: "还没进入「人类业务验收」列",
      gate_pending: "停在「人类业务验收」门禁上，等人审批放行",
    } satisfies Record<EvidenceMissing, string>,
  },
  trace: {
    title: "追溯链",
    unrecorded: "未记录",
    unread: "读取失败，无法判断这一环有没有记录",
    indistinguishable: "未记录（平台无法区分 needs 与用例）",
    baselineNote:
      "平台没有 needs 与用例实体，也不记录附件产生于哪一列：这两环读的是该任务在 AI 阶段开始之前上传的评论附件",
    rings: {
      needs: "needs",
      requirements: "requirements",
      cases: "用例",
      mergeRequest: "MR",
      artifact: "制品",
    } satisfies Record<TraceKey, string>,
    versions: "{count} 个版本",
    pinnedVersion: "这一环记录的是第 {version} 版；链接打开的是最新版本",
  },
} as const;
