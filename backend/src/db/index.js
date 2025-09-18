import 'dotenv/config';
import pg from 'pg';


export const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    // ssl: { rejectUnauthorized: false }, // uncomment if using cloud Postgres with SSL
});


export async function ensureDb() {
    // Quick connectivity check
    const { rows } = await pool.query('SELECT 1 as ok');
    return rows[0]?.ok === 1;
}