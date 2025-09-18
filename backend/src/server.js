import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { ensureDb, pool } from './db/index.js';
import { runAgent } from './agent.js';


const app = express();
app.use(cors());
app.use(express.json());


app.get('/health', async (_req, res) => {
    try {
        await ensureDb();
        // Optional tuning for better search results
        await pool.query("SET hnsw.ef_search = 64;");
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ ok: false, error: String(e) });
    }
});


app.post('/api/agent', async (req, res) => {
    try {
        const { message } = req.body;
        if (!message) return res.status(400).json({ error: 'message required' });


        const result = await runAgent(message);
        res.json(result);
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Agent error', detail: String(e) });
    }
});


const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Backend listening on http://localhost:${PORT}`));