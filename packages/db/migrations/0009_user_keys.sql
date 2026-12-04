-- Secret steganography keys (ADR 10). The raw key is shown to the user once and never stored: only
-- its SHA-256 (hex) is. The key has 256 random bits, so a fast hash is enough; there is nothing to
-- brute-force. Passwords stay in users.password_hash as argon2id; there is no plaintext column.
CREATE TABLE user_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key_hash     text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  -- Short public id the UI shows so a user can tell keys apart without seeing the key.
  fingerprint  text GENERATED ALWAYS AS (left(key_hash, 8)) STORED,
  -- The key this one replaced on rotation. SET NULL keeps the row if the old one is ever purged.
  rotated_from uuid REFERENCES user_keys (id) ON DELETE SET NULL,
  revoked_at   timestamptz,
  last_used_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- At most one active key per user; also serves "find the active key of a user".
CREATE UNIQUE INDEX user_keys_one_active_idx ON user_keys (user_id) WHERE revoked_at IS NULL;
-- Foreign key lookups (history of a user's keys, rotation chain).
CREATE INDEX user_keys_user_idx ON user_keys (user_id, created_at DESC);
CREATE INDEX user_keys_rotated_from_idx ON user_keys (rotated_from) WHERE rotated_from IS NOT NULL;
