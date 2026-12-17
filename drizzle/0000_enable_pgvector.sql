-- Custom SQL migration: enable pgvector for embedding columns (vector(768)).
-- Neon supports this extension on all plans; the database owner can create it.
CREATE EXTENSION IF NOT EXISTS vector;
