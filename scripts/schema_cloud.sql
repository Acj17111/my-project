-- 家装工程项目平台 · 云数据库结构（幂等，可重复执行）
--
-- 执行方式：必须走 MCP 工具 mcp__genie-baas__workbuddy_cloudservice_db_exec_sql，
--   mode=migrate，applicationId=wbapp_S1WAqjSutrgZ2pCdP3rXSU，**一次一条语句**。
--   本文件是结构清单与可重放记录，不能整段一次性提交（工具不支持多语句）。
--
-- 授权模型（既定架构，勿擅自收紧）：
--   服务端进程用应用密钥直接访问数据库，前端不下发任何密钥；行级权限由应用层
--   （会话/角色/项目归属）承担，因此 RLS 策略对 anon/authenticated 全放行。
--   收紧策略会让服务端写不进去，属于设计外改动。

-- 1) 集合文档表：一行一条业务记录
CREATE TABLE IF NOT EXISTS public.records (
  collection text        NOT NULL,
  id         text        NOT NULL,
  data       jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (collection, id)
);

-- 2) 全局单例元数据：counters / countersV2 / sessions / accounts 等
CREATE TABLE IF NOT EXISTS public.app_meta (
  key        text        PRIMARY KEY,
  value      jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3) 按集合查询的热路径索引（records 无自增列，故无需序列授权）
CREATE INDEX IF NOT EXISTS records_collection_idx ON public.records (collection);

-- 4) 表注释（写明用途与授权边界）
COMMENT ON TABLE public.records IS '集合文档存储：每行一条业务记录（collection=集合名, id=记录主键, data=原始 JSON 文档）。授权边界在应用服务端：数据库仅由服务端密钥访问，不要给前端下发密钥；RLS 策略 USING(true) 仅让服务端以 anon 身份读写，细粒度权限由应用层鉴权承担。';
COMMENT ON TABLE public.app_meta IS '全局单例元数据：counters、countersV2、sessions、accounts 等非集合对象按 key 存一条记录。授权边界在应用服务端：数据库仅由服务端密钥访问，不要给前端下发密钥；RLS 策略 USING(true) 仅让服务端以 anon 身份读写，细粒度权限由应用层鉴权承担。';

-- 5) 表级授权（漏这步会得到形似策略失效的 42501）
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.records TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.app_meta TO authenticated, anon;

-- 6) 开启 RLS
ALTER TABLE public.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_meta ENABLE ROW LEVEL SECURITY;

-- 7) 放行策略（PostgreSQL 无 CREATE POLICY IF NOT EXISTS，重跑前先 DROP）
DROP POLICY IF EXISTS records_select_all ON public.records;
CREATE POLICY records_select_all ON public.records FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS records_insert_all ON public.records;
CREATE POLICY records_insert_all ON public.records FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS records_update_all ON public.records;
CREATE POLICY records_update_all ON public.records FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS records_delete_all ON public.records;
CREATE POLICY records_delete_all ON public.records FOR DELETE TO anon, authenticated USING (true);

DROP POLICY IF EXISTS app_meta_select_all ON public.app_meta;
CREATE POLICY app_meta_select_all ON public.app_meta FOR SELECT TO anon, authenticated USING (true);
DROP POLICY IF EXISTS app_meta_insert_all ON public.app_meta;
CREATE POLICY app_meta_insert_all ON public.app_meta FOR INSERT TO anon, authenticated WITH CHECK (true);
DROP POLICY IF EXISTS app_meta_update_all ON public.app_meta;
CREATE POLICY app_meta_update_all ON public.app_meta FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS app_meta_delete_all ON public.app_meta;
CREATE POLICY app_meta_delete_all ON public.app_meta FOR DELETE TO anon, authenticated USING (true);
