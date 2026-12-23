-- Chavanni schema v3: user-loaded broker recipes (issue #211).

CREATE TABLE broker_recipes (
    id TEXT PRIMARY KEY,
    toml_text TEXT NOT NULL,
    created_at TEXT NOT NULL
) STRICT;
