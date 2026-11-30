ALTER TABLE runtime_sessions ADD COLUMN effective_pi_surface TEXT CHECK (effective_pi_surface IN ('terminal', 'chat'));
