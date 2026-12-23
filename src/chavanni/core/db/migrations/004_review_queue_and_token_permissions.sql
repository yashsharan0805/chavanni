-- Chavanni schema v4: review queue, submission receipts, and MCP token permissions (issue #212).

ALTER TABLE mcp_tokens ADD COLUMN permissions TEXT NOT NULL DEFAULT '["read"]';
ALTER TABLE mcp_tokens ADD COLUMN paused_at TEXT;

CREATE TABLE review_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('statement', 'change_set')),
    state TEXT NOT NULL CHECK (state IN ('pending', 'applied', 'rejected', 'failed', 'undone')),
    producer TEXT NOT NULL,
    producer_label TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    content_sha256 TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    dedup_key TEXT,
    sources_json TEXT NOT NULL DEFAULT '[]',
    owner_choices_json TEXT NOT NULL DEFAULT '{}',
    preview_revision TEXT,
    applied_result_json TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT
) STRICT;

CREATE TABLE review_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    review_item_id INTEGER REFERENCES review_items(id),
    producer TEXT NOT NULL,
    producer_label TEXT NOT NULL,
    retry_key TEXT,
    content_sha256 TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    submitted_at TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX uq_review_submissions_producer_retry
    ON review_submissions(producer, retry_key)
    WHERE retry_key IS NOT NULL;

CREATE INDEX idx_review_items_state_created
    ON review_items(state, created_at DESC, id DESC);

CREATE INDEX idx_review_items_dedup_key
    ON review_items(dedup_key)
    WHERE dedup_key IS NOT NULL;

CREATE INDEX idx_review_submissions_item
    ON review_submissions(review_item_id);
