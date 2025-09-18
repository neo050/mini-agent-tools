# Mini Agent Tools

## Prerequisites
- Node.js 18+
- npm 9+
- Docker Desktop (with Docker Compose v2)
- OpenAI API key with access to `gpt-4o-mini` and `text-embedding-3-small`

## 1. Configure environment variables
1. Copy the sample file and fill in your values:
   ```powershell
   cd backend
   Copy-Item .env.example .env -Force
   ```
2. Set the following variables inside `backend/.env`:
   ```dotenv
   # OpenAI
   OPENAI_API_KEY=sk-your-openai-key
   CHAT_MODEL=gpt-4o-mini
   EMBEDDINGS_MODEL=text-embedding-3-small
   EMBED_DIM=1536

   # Local Postgres (matches docker-compose defaults)
   DATABASE_URL=postgresql://postgres:postgres@localhost:5433/agentdb?sslmode=disable
   PGV_TABLE=docs

   # Optional: tune chunking or override models
   # PGV_CHUNK_SIZE=500
   # CHUNK_SIZE=700

   # Docker Compose defaults
   POSTGRES_USER=postgres
   POSTGRES_PASSWORD=postgres
   POSTGRES_DB=agentdb
   PG_HOST_PORT=5433
   PGADMIN_HOST_PORT=5050
   PGADMIN_DEFAULT_EMAIL=admin@example.com
   PGADMIN_DEFAULT_PASSWORD=adminadmin

   # HTTP port the Express backend listens on
   PORT=8520
   ```
   Adjust `PORT` or the Vite proxy (`frontend/vite.config.js`) if you prefer a different backend port.

## 2. Start Postgres with pgvector
```powershell
cd backend
npm install
docker compose up -d db
```
- The container exposes Postgres on `localhost:5433` and runs `db/init/schema.sql` on first boot.
- To verify the database:
  ```powershell
  docker compose exec db psql -U postgres -d agentdb -c "\\dt"
  docker compose exec db psql -U postgres -d agentdb -c "SELECT * FROM balances;"
  ```
  Expected seed row: user `123` with balance `250`.

### Sample schema & seed data
`db/init/schema.sql` creates and seeds the tables used by the agent:
```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS docs (
    id BIGSERIAL PRIMARY KEY,
    content TEXT NOT NULL,
    metadata JSONB,
    embedding VECTOR (1536) NOT NULL
);
CREATE TABLE IF NOT EXISTS balances (
    user_id TEXT PRIMARY KEY,
    balance INTEGER NOT NULL DEFAULT 0
);
INSERT INTO balances (user_id, balance)
VALUES ('123', 250) ON CONFLICT (user_id) DO NOTHING;
```

## pgAdmin (Docker) - how to connect
This project ships with pgAdmin in Docker so you can inspect Postgres visually.

1. Start the stack:
   ```powershell
   docker compose up -d
   ```
   pgAdmin is available at `http://localhost:5050`.

   Default login (from env vars):
   - Email: `admin@example.com`
   - Password: `adminadmin`

   If you changed `PGADMIN_DEFAULT_EMAIL` or `PGADMIN_DEFAULT_PASSWORD`, use your values.

2. Log in to pgAdmin:
   - Browse to `http://localhost:5050`.
   - Sign in with the email/password above.

3. Register the database server:
   - In pgAdmin, choose `Object -> Register -> Server...`.
   - Fill in the fields:
     - Name: `Local Postgres (docker)`
     - Host name/address: `db`
     - Port: `5432`
     - Maintenance database: `agentdb`
     - Username: `postgres`
     - Password: `postgres`
   - Click Save and expand the new server to view `agentdb`.

## 3. Ingest the policy corpus (RAG index)
With Postgres running and your OpenAI key configured:
```powershell
cd backend
npm run ingest
```
This script reads `backend/data/docs/*`, chunks the files, and stores embeddings in the `docs` table. Rerun the command whenever you update the source documents.

## 4. Run the backend API
```powershell
cd backend
npm run dev
```
The server listens on `http://localhost:8520` (or the `PORT` you configured). Health check:
```powershell
curl http://localhost:8520/health
```

## 5. Run the frontend
```powershell
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. The Vite dev server proxies `/api` and `/health` to `http://localhost:8520`; update `frontend/vite.config.js` if you change the backend port.

## 6. Example queries to try
- `According to the Microsoft Global Human Rights Statement, what are the key focus areas?`
- `Retrieve the account balance for user 123.`
- `Which document outlines supplier conduct requirements?`
- `How should I process user data under the privacy statement?`

You can also interact via curl:
```powershell
curl -X POST http://localhost:8520/api/agent -H "Content-Type: application/json" -d '{"message":"According to the Microsoft Global Human Rights Statement, what are the key focus areas?"}'
```

## Shutdown & cleanup
```powershell
docker compose down
```
Run with `docker compose down -v` to clear the Postgres volume if you need a fresh database.
