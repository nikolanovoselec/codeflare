ALTER TABLE runtime_sessions ADD COLUMN pi_surface TEXT CHECK (pi_surface IN ('terminal', 'chat'));
ALTER TABLE runtime_sessions ADD COLUMN pi_surface_generation INTEGER NOT NULL DEFAULT 0 CHECK (pi_surface_generation >= 0);
ALTER TABLE runtime_sessions ADD COLUMN pi_surface_sequence INTEGER NOT NULL DEFAULT 0 CHECK (pi_surface_sequence >= 0);
