-- Phase 9: sign-in identities from external providers (Supabase Auth).
-- One row links a provider account (subject = the provider's user id) to a KEX user.
CREATE TABLE user_identities (
  id             bigserial PRIMARY KEY,
  user_id        bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider       text NOT NULL,
  subject        text NOT NULL,
  email          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz,
  UNIQUE (provider, subject)
);
CREATE INDEX user_identities_user_idx ON user_identities (user_id);
