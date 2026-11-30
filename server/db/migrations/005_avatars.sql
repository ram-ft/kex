-- Phase 8: uploaded avatars (users and organizations). The image type is detected
-- from the file's bytes at upload time and stored with the key.
ALTER TABLE users ADD COLUMN avatar_type text;
ALTER TABLE organizations ADD COLUMN avatar_type text;
ALTER TABLE users ADD COLUMN avatar_updated_at timestamptz;
ALTER TABLE organizations ADD COLUMN avatar_updated_at timestamptz;
