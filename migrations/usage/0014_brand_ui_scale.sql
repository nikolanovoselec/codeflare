ALTER TABLE deployment_branding ADD COLUMN ui_scale INTEGER NOT NULL DEFAULT 90 CHECK (ui_scale IN (80, 90, 100, 110, 120));
