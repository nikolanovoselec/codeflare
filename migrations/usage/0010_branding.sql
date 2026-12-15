CREATE TABLE deployment_branding (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  title TEXT NOT NULL DEFAULT '',
  accent_color TEXT NOT NULL DEFAULT '',
  icon_version TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  CHECK ((icon_version = '' AND icon = '') OR (length(icon_version) = 64 AND length(icon) BETWEEN 1 AND 87384))
);
