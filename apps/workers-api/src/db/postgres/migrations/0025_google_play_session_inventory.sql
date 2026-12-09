CREATE TABLE google_play_session_inventory (
  session_id text NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  scope text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  token_hashes jsonb NOT NULL CHECK (jsonb_typeof(token_hashes) = 'array'),
  PRIMARY KEY (session_id, scope)
);
