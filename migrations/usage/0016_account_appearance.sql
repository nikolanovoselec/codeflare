CREATE TABLE account_appearance (
  owner_key TEXT PRIMARY KEY NOT NULL,
  accent_color TEXT,
  font_family TEXT,
  ui_scale INTEGER CHECK (ui_scale IN (80, 90, 100, 110, 120))
);
