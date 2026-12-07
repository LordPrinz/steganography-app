-- Per-image placement keys (ADR 12). The user's key is kept sealed with AES-256-GCM under the API's
-- KEY_ENCRYPTION_KEY (iv 12 || ciphertext 32 || tag 16), so the API can derive an image key without the
-- user typing theirs. Null for keys issued before this migration and for every key once revoked.
ALTER TABLE user_keys ADD COLUMN wrapped_key bytea;
ALTER TABLE user_keys ADD CONSTRAINT user_keys_wrapped_key_chk
  CHECK (wrapped_key IS NULL OR octet_length(wrapped_key) = 60);

-- A stego image remembers which key version and salt placed its frame. Neither is secret: without the
-- user's key they give nothing. SET NULL keeps the image if a key row is ever purged; it then decodes
-- like a legacy image.
ALTER TABLE images ADD COLUMN placement_salt bytea;
ALTER TABLE images ADD COLUMN placement_key_id uuid REFERENCES user_keys (id) ON DELETE SET NULL;
ALTER TABLE images ADD CONSTRAINT images_placement_salt_chk
  CHECK (placement_salt IS NULL OR octet_length(placement_salt) = 16);
ALTER TABLE images ADD CONSTRAINT images_placement_key_chk
  CHECK (placement_key_id IS NULL OR placement_salt IS NOT NULL);

-- Decode of a re-uploaded copy finds the placement by content hash among the user's images.
CREATE INDEX images_user_sha256_placement_idx ON images (user_id, sha256, created_at DESC)
  WHERE placement_salt IS NOT NULL;
-- Foreign key lookups from user_keys.
CREATE INDEX images_placement_key_idx ON images (placement_key_id) WHERE placement_key_id IS NOT NULL;
