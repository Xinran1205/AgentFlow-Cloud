-- 历史行没有可靠时间，先加列再设默认值，避免给旧任务填上升级时间。
ALTER TABLE af_run ADD COLUMN IF NOT EXISTS accepted_at timestamptz;
ALTER TABLE af_run ALTER COLUMN accepted_at SET DEFAULT statement_timestamp();

CREATE INDEX IF NOT EXISTS af_run_waiting_idx
    ON af_run (agent COLLATE "C", version COLLATE "C", accepted_at ASC NULLS FIRST, id)
    WHERE state='waiting' AND attempt=0;
