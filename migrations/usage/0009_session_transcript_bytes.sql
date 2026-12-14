ALTER TABLE runtime_sessions ADD COLUMN transcript_bytes INTEGER CHECK (transcript_bytes >= 0);
