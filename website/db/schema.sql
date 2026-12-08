CREATE TABLE IF NOT EXISTS website_preregistrations (
  email text PRIMARY KEY CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 5 AND 254),
  platform text NOT NULL CHECK (platform IN ('android', 'ios', 'both')),
  consent_accepted boolean NOT NULL CHECK (consent_accepted),
  consent_text text NOT NULL,
  status text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'unsubscribed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS website_registration_limits (
  key text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS website_limits_window ON website_registration_limits (window_start);
