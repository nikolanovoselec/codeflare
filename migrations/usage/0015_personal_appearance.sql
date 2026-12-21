ALTER TABLE deployment_branding ADD COLUMN allow_personal_overrides INTEGER NOT NULL DEFAULT 0 CHECK (allow_personal_overrides IN (0, 1));
