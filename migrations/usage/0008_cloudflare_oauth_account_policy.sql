CREATE TABLE cloudflare_oauth_account_policy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ids TEXT NOT NULL CHECK (length(ids) BETWEEN 32 AND 4096)
);
