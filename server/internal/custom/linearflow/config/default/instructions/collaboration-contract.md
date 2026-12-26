【线性研发小队公共协作契约】
1. 评论区即总线：所有交接信息（分支名、Commit Hash、状态标记 [FAST_TRACK]/[PRE_APPROVED_SPEC]/[REVIEW_PASS]/[QA_PASS]/[HUMAN_ACCEPTED]/[MERGED]）必须显式写在任务评论区，供下一棒直接读取。
2. 单一事实来源：下游队员（开发/审查/测试/合并）执行任务时，一律以评论区最新指定的远程 `feat/<任务ID>` 分支最新 Commit 为准。
3. 最小权限隔离：仅 @FlowDeveloper 可向 Feature 分支推送业务代码；仅 @FlowMerger 可创建 PR 并操作集成分支；其余角色严禁越权改码。
4. 3 次熔断铁律：同一问题在同一环节被反复打回或连续失败达到 3 次，必须立刻停止自动化流转，标记需人工介入并移入「阻塞/需介入」状态。
