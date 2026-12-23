-- Chavanni schema v2: passkey RP scoping and one-time start sign-in codes (issue #219).

ALTER TABLE webauthn_credentials ADD COLUMN rp_id TEXT;

CREATE TABLE start_signin_codes (
    code_hash TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL,
    handoff_file TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT
) STRICT;

CREATE INDEX idx_start_signin_codes_expires ON start_signin_codes(expires_at);
