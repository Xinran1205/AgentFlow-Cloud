-- 原有尝试保留无期限约定。两个字段同时为空，或同时构成有限授权。
ALTER TABLE af_attempt
    ADD COLUMN IF NOT EXISTS lease_seconds integer,
    ADD COLUMN IF NOT EXISTS expires_at timestamptz
        CONSTRAINT af_attempt_lease_check CHECK (
            (lease_seconds IS NULL AND expires_at IS NULL) OR
            (lease_seconds IS NOT NULL AND lease_seconds > 0 AND expires_at IS NOT NULL AND isfinite(expires_at))
        );
