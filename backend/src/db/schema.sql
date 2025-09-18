CREATE EXTENSION IF NOT EXISTS vector;

-- Optional for UUIDs (we'll avoid dependency by using bigserial)
-- CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Vector table for RAG (1536 dims for text-embedding-3-small)
CREATE TABLE IF NOT EXISTS docs (
    id BIGSERIAL PRIMARY KEY,
    content TEXT NOT NULL,
    metadata JSONB,
    embedding VECTOR (1536) NOT NULL
);

-- Recommended IVF index (requires ANALYZE and some data to create efficiently)
-- Adjust lists depending on dataset size
-- CREATE INDEX IF NOT EXISTS docs_embedding_idx
-- ON docs USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);

-- Simple table for bonus DB tool
CREATE TABLE IF NOT EXISTS balances (
    user_id TEXT PRIMARY KEY,
    balance INTEGER NOT NULL DEFAULT 0
);

INSERT INTO
    balances (user_id, balance)
VALUES ('123', 250) ON CONFLICT (user_id) DO NOTHING;