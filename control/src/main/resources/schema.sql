CREATE TABLE IF NOT EXISTS af_run (
    id uuid PRIMARY KEY,
    agent text NOT NULL,
    version text NOT NULL,
    input text NOT NULL,
    state text NOT NULL DEFAULT 'waiting',
    attempt integer NOT NULL DEFAULT 0,
    worker text,
    publication_id uuid UNIQUE,
    result jsonb,
    failure text,
    CHECK ((attempt = 0 AND worker IS NULL AND state = 'waiting')
        OR (attempt > 0 AND worker IS NOT NULL AND state IN ('running','succeeded','failed'))),
    CHECK ((state IN ('waiting','running') AND publication_id IS NULL AND result IS NULL AND failure IS NULL)
        OR (state = 'succeeded' AND publication_id IS NOT NULL AND result IS NOT NULL AND failure IS NULL)
        OR (state = 'failed' AND publication_id IS NOT NULL AND result IS NULL AND failure IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS af_attempt (
    run_id uuid NOT NULL REFERENCES af_run(id),
    attempt integer NOT NULL,
    worker text NOT NULL,
    grant_id uuid NOT NULL UNIQUE,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (run_id, attempt)
);
