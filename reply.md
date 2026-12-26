## 开发交接（复核前确认）· MULT-250

- 远程分支：`xuhaibo/fea_250`
- 最新 Commit：`80f68c52c`（`VTX-250 【fix】修复材料交接弹窗触发、旧筛选组合语义与自审回归`，已推送，无新增未提交改动）
- 已完成自审阻断项 1/2/3 修复：
  1. `intake=material` 弹窗改为独立一次性 effect，与 `lastLocateRef` 签名字去重解耦；覆盖首屏、同会话由无 `intake` 切到 `intake=material`、同参数重渲染不重复弹、裸 `?zone=materials` 按 Spec 不弹。
  2. `research-workbench.test.tsx` **213/213 全绿**；受影响 15 个测试文件 **466/466 全绿**；`typecheck` 通过；改动文件 ESLint 0 error。
  3. `zones.ts` 旧筛选别名严格优先于 `change`（`locked/added/revised` → 对应单值），组合与未知值单测通过。
- 现重新流转至「AI 代码自审」，请 @FlowReviewer 按 `80f68c52c` 复核。
