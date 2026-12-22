-- Allow fixed-deposit assignments to replay with the rest of the ledger history.
CREATE TABLE user_actions_new (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    after_commit INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('edit', 'delete', 'remove', 'add', 'link', 'fd_assign')),
    instrument_id INTEGER REFERENCES instruments(id),
    content TEXT NOT NULL,
    content_sha TEXT NOT NULL,
    checksum TEXT NOT NULL
) STRICT;

INSERT INTO user_actions_new (seq, after_commit, kind, instrument_id, content, content_sha, checksum)
SELECT seq, after_commit, kind, instrument_id, content, content_sha, checksum FROM user_actions;

-- Even an undone action's number must never be issued again.
INSERT INTO sqlite_sequence(name, seq)
SELECT 'user_actions_new', seq FROM sqlite_sequence
WHERE name = 'user_actions'
  AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'user_actions_new');

UPDATE sqlite_sequence
SET seq = MAX(seq, COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'user_actions'), seq))
WHERE name = 'user_actions_new';

DROP TABLE user_actions;
ALTER TABLE user_actions_new RENAME TO user_actions;
CREATE INDEX idx_user_actions_instrument ON user_actions(instrument_id);
