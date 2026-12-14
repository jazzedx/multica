  // 项目交付看板的示例数据（计划层）。
  // 计划部分逐条取自 ONES wiki《总体计划和安排》上下篇 2026-12-07 的本地快照：七个迭代、五个里程碑、
  // 36 条计划任务（图 11 的文字清单，起止日期照图上原文）。
  // 状态、执行任务数、风险原因和候选池是示例，按 12-07 这一天编的，形状参照任务看板的示例数据。
  // 负责人写成化名（名字拼音的首字母）。图 11 里带括号的照抄；#1、#2、#29 三条图上没写，按 6.3 的分工补上；其余 15 条待定。
  const PLAN = {
    name: "Vertex Harness 总体计划",
    // 计划从哪个月开始。迭代的月份依次列出，跨年时按顺序推算年份；这里的值只是示例，不是固定条件。
    start: "2026-12",
    today: "12-07",
    rule: "迭代末最后两个工作日评审，只判通过或不通过；未完成顺延，不从别的方向抽人；新增需求只进候选池，不插队",
    iterations: [
      { month: "2026-12", theme: "立底座、逆向破题", results: ["看板与网关可用", "三维、二维逆向各一条最小产线", "CATIA 读取器跑通"] },
      { month: "2027-01", theme: "流水线跑通", results: ["四条产线自动回归", "第一个典型零件从导入到出图贯通"] },
      { month: "2027-02", theme: "转换补齐、内核加厚", results: ["五种来源读取器齐全", "装配关系还原", "内核曲面与厚度可用"] },
      { month: "2027-03", theme: "三家样本验收（闸口）", results: ["北汽、奇瑞、瑞泰各一个零件走完导入到导出"] },
      { month: "2027-04", theme: "CAD 试点、工具包铺开", results: ["自有三维 CAD 能改真实零件", "专业工具包上线 6 个"] },
      { month: "2027-05", theme: "自有 CAD 可用", results: ["二维 CAD 与工程图打通", "导出回写五种格式", "工具包齐 12 个"] },
      { month: "2027-06", theme: "端到端交付验收", results: ["三类客户零件端到端跑通，客户签字"] },
    ],
    milestones: [
      { id: "M1", date: "2027-01-31", name: "底座跑通第一个典型零件", accept: "草图到零件到出图主干流程走通，有可运行的样例" },
      { id: "M2", date: "2027-03-20", name: "数据转换走通三家真实零件", accept: "北汽、奇瑞、瑞泰各一个横梁或总成件走完导入到导出，转换报告齐全" },
      { id: "M3", date: "2027-03-31", name: "两个产品的核心目标全部接通", accept: "三维草图 / 建模 / 装配、三维工程图、二维绘图与标注，都有可演示的能力" },
      { id: "M4", date: "2027-05-15", name: "自有 CAD 试点替代外部 CAD", accept: "一个真实零件在 VertexCAD 里完整做完并被客户认可" },
      { id: "M5", date: "2027-06-10", name: "端到端交付验收", accept: "三类典型零件端到端跑通，客户签字" },
    ],
    // res：这条计划任务支撑哪个迭代的第几条「必须看到的结果」，下标从 0 起。
    // st：done 已完成、prog 进行中、risk 有风险、todo 未开始。issues 是已拆出的执行任务数，done 是其中已完成的；
    // linked 是示例数据里能打开接力详情的执行任务（任务看板的 VTX 编号）。why 是有风险的原因。
    tasks: [
      // ---- 里程碑一 ----
      { id: 1, name: "流水线底座与协同看板最小可用", owner: "zqh", group: "产线组", start: "12-01", end: "12-31", res: [[1, 0]], st: "prog", issues: 4, done: 1 },
      { id: 2, name: "模型网关接入本地模型", owner: "zz、lzw", group: "产线组", start: "12-01", end: "12-31", res: [[1, 0]], st: "risk", issues: 0, why: "已到开始日期，未开始；执行任务未建单" },
      { id: 3, name: "逆向三维 CAD 产线", owner: "zyh", group: "产线组", start: "12-01", end: "01-15", res: [[1, 1], [2, 0]], st: "risk", issues: 3, done: 0, linked: ["VTX-38"], why: "回归集 v0 有 2 项回归未通过" },
      { id: 4, name: "逆向二维 CAD 产线", owner: "zyh", group: "产线组", start: "12-01", end: "01-15", res: [[1, 1], [2, 0]], st: "prog", issues: 2, done: 0 },
      { id: 5, name: "建模内核产品线", owner: "wwr", group: "产线组", start: "12-01", end: "01-31", res: [[2, 0]], st: "prog", issues: 2, done: 0 },
      { id: 6, name: "约束引擎产线", owner: "zjf", group: "产线组", start: "12-01", end: "01-31", res: [[2, 0]], st: "risk", issues: 0, why: "已到开始日期，未开始；执行任务未建单" },
      { id: 7, name: "PLM 二开产线", owner: "cw", group: "产线组", start: "12-01", end: "03-31", res: [[2, 0]], st: "risk", issues: 2, done: 0, linked: ["VTX-14"], why: "迁移方案的范围待确认，已等 2 天 23 小时" },
      { id: 8, name: "CATIA / Geoshape 读取器", owner: null, group: "产品组", start: "12-10", end: "01-20", res: [[1, 2], [2, 1], [3, 0]], st: "prog", issues: 3, done: 0, linked: ["VTX-34", "VTX-36"] },
      { id: 9, name: "几何内核基础造型", owner: "wwr", group: "产品组", start: "12-01", end: "01-31", res: [[3, 2]], st: "prog", issues: 2, done: 0 },
      { id: 10, name: "约束引擎草图求解", owner: "zjf", group: "产品组", start: "12-01", end: "01-31", res: [[2, 0]], st: "prog", issues: 1, done: 0 },
      { id: 11, name: "逆向合规评审", owner: null, group: "产线组", start: "12-01", end: "12-10", res: [], st: "risk", issues: 1, done: 0, why: "12-10 到期，法务与安全评审未排期" },
      // ---- 里程碑二 ----
      { id: 12, name: "特征识别与原生重建", owner: null, group: "产品组", start: "01-05", end: "03-15", res: [[2, 1]], st: "todo", issues: 0 },
      { id: 13, name: "模板库与建模序列", owner: null, group: "产品组", start: "01-10", end: "03-20", res: [[4, 0]], st: "todo", issues: 0 },
      { id: 14, name: "五种来源读取器齐全", owner: null, group: "产品组", start: "02-01", end: "03-10", res: [[3, 0]], st: "todo", issues: 0 },
      { id: 15, name: "装配关系还原", owner: null, group: "产品组", start: "02-15", end: "03-20", res: [[3, 1]], st: "todo", issues: 0 },
      { id: 16, name: "三家样本验收（闸口）", owner: null, group: "产品组", start: "03-01", end: "03-31", res: [[4, 0]], st: "todo", issues: 0 },
      { id: 17, name: "建模智能体草图模块", owner: "yrf", group: "产品组", start: "01-05", end: "02-10", res: [[2, 1]], st: "todo", issues: 0 },
      { id: 18, name: "建模智能体零件设计", owner: "yrf", group: "产品组", start: "02-01", end: "03-20", res: [[2, 1]], st: "todo", issues: 0 },
      { id: 19, name: "工程图智能体出图模块", owner: "yz", group: "产品组", start: "01-10", end: "03-20", res: [[2, 1]], st: "todo", issues: 0 },
      { id: 20, name: "几何内核曲面偏置与厚度", owner: "wwr", group: "产品组", start: "02-01", end: "03-25", res: [[3, 2]], st: "todo", issues: 0 },
      { id: 21, name: "约束引擎装配约束", owner: "zjf", group: "产品组", start: "02-01", end: "03-25", res: [[3, 1]], st: "todo", issues: 0 },
      { id: 22, name: "断面 / RPS / 硬点三个系统", owner: null, group: "工具包组", start: "02-01", end: "03-31", res: [[4, 0], [5, 1]], st: "todo", issues: 0 },
      { id: 23, name: "专业工具包首批 4 个", owner: null, group: "工具包组", start: "02-15", end: "03-31", res: [[5, 1]], st: "todo", issues: 0 },
      // ---- 里程碑三 ----
      { id: 24, name: "原生三维 CAD 试点替代", owner: "yrf", group: "产品组", start: "04-01", end: "05-15", res: [[5, 0]], st: "todo", issues: 0 },
      { id: 25, name: "几何内核抽壳与复杂圆角", owner: "wwr", group: "产品组", start: "04-01", end: "05-10", res: [[5, 0]], st: "todo", issues: 0 },
      { id: 26, name: "换参与建模序列重放", owner: null, group: "产品组", start: "04-01", end: "05-10", res: [[5, 0]], st: "todo", issues: 0 },
      { id: 27, name: "装配机械联动与装配结构", owner: "yrf", group: "产品组", start: "04-01", end: "05-10", res: [[5, 0]], st: "todo", issues: 0 },
      { id: 28, name: "专业工具包第二批 6 个", owner: null, group: "工具包组", start: "04-01", end: "05-15", res: [[5, 1], [6, 2]], st: "todo", issues: 0 },
      { id: 29, name: "流水线模板与组件库", owner: "jzd、zjs", group: "产线组", start: "04-01", end: "05-15", res: [], st: "todo", issues: 0 },
      { id: 30, name: "Geoshape 知识库基础组件", owner: "fxr", group: "交付组", start: "04-01", end: "05-15", res: [[7, 0]], st: "todo", issues: 0 },
      // ---- 里程碑四 ----
      { id: 31, name: "原生二维 CAD 与工程图打通", owner: "yz", group: "产品组", start: "05-01", end: "06-05", res: [[6, 0]], st: "todo", issues: 0 },
      { id: 32, name: "导出回写五种格式", owner: null, group: "产品组", start: "05-01", end: "06-05", res: [[6, 1]], st: "todo", issues: 0 },
      { id: 33, name: "工程图标注全量", owner: "yz", group: "产品组", start: "05-01", end: "06-05", res: [[6, 0]], st: "todo", issues: 0 },
      { id: 34, name: "专业工具包收尾 2 个", owner: null, group: "工具包组", start: "05-10", end: "06-05", res: [[6, 2]], st: "todo", issues: 0 },
      { id: 35, name: "三类客户零件端到端验收", owner: null, group: "交付组", start: "05-20", end: "06-10", res: [[7, 0]], st: "todo", issues: 0 },
      { id: 36, name: "交付清单与运营手册", owner: null, group: "产线组", start: "06-01", end: "06-10", res: [[7, 0]], st: "todo", issues: 0 },
    ],
    // 候选池：计划正文里有、但没有排进 36 条的工作。新增需求只登记在这里，等下一次排期评审。
    pool: [
      { name: "转换报告：每个模型给出路线、成功率、丢失特征和需人工确认项", from: "下篇 4.6 第 10 项，未排进 36 条", at: "12-05", review: "第 2 迭代评审" },
      { name: "数据沉淀：每次转换留存中间表示与结果，按来源和零件类型归档", from: "下篇 4.6 第 11 项，未排进 36 条", at: "12-05", review: "第 2 迭代评审" },
      { name: "Geoshape 数据的双向转换验证", from: "下篇 4.5", at: "12-06", review: "第 3 迭代评审" },
      { name: "2D 总布置图生成", from: "上篇 3.7，本期后置", at: "12-04", review: "第 7 迭代之后" },
    ],
  };
