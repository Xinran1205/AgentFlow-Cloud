-- 授权时间不能证明进程收到过授权。历史尝试和新尝试均从 NULL 开始。
ALTER TABLE af_attempt ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz;
