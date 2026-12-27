CREATE TABLE account_guided_tours (
  owner_key TEXT NOT NULL,
  slot TEXT NOT NULL,
  value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 48),
  PRIMARY KEY (owner_key, slot)
);
