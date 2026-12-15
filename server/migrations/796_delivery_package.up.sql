-- 交付扩展：一行补充一个 project 在交付看板上手填的三项信息。
--
-- 刻意不建外键：项目删除由 handler 在同一事务里清理（DeleteProject），读取一律
-- 以「可见项目」为左表，所以孤儿行既写不进列表，也不会因外键阻塞项目侧的批量
-- 操作。
--
-- 不存负责人与计划起止：这两列读时取 project 自身的 lead_id / start_date /
-- due_date，多存一份就会双写漂移。
CREATE TABLE delivery_package (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    project_id UUID NOT NULL,
    -- '' 是未分组；其余四值与 v4 原型的分组下拉一致。首版把取值写进 CHECK，
    -- 数据契约固定，将来加分组再走一次迁移。
    category_id TEXT NOT NULL DEFAULT ''
        CHECK (category_id IN ('', 'pipeline', 'product', 'delivery', 'toolkit')),
    -- 交付产物 / 交付对象是两段自由文本，界面上单行输入、两行截断。
    delivery_artifact TEXT NOT NULL DEFAULT ''
        CHECK (char_length(delivery_artifact) <= 500),
    delivery_target TEXT NOT NULL DEFAULT ''
        CHECK (char_length(delivery_target) <= 500),
    -- 首版恒为 0：列表按 position 再按项目自身顺序，翻页时行不跳。
    position INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
