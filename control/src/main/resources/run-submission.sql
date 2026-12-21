-- 单调用方部署。历史任务没有提交键，仍允许同一调用方按次新建。
ALTER TABLE af_run
    ADD COLUMN IF NOT EXISTS caller_id text NOT NULL DEFAULT 'local',
    ADD COLUMN IF NOT EXISTS submission_key varchar(128) COLLATE "C";

CREATE UNIQUE INDEX IF NOT EXISTS af_run_submission_uq
    ON af_run (caller_id, submission_key);
