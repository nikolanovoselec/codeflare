ALTER TABLE deployment_branding ADD COLUMN tips_default INTEGER NOT NULL DEFAULT 0 CHECK (tips_default IN (0, 1));
ALTER TABLE deployment_branding ADD COLUMN tips_revision INTEGER NOT NULL DEFAULT 0;
