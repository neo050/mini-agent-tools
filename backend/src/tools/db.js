import { pool } from '../db/index.js';


export async function getBalance(userId) {
    const { rows } = await pool.query('SELECT balance FROM balances WHERE user_id=$1', [userId]);
    return { userId, balance: rows[0]?.balance ?? 0 };
}