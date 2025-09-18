import React, { useState } from 'react';


export default function App() {
    const [query, setQuery] = useState('');
    const [answer, setAnswer] = useState('');
    const [chunks, setChunks] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');


    async function send() {
        setLoading(true);
        setError('');
        setAnswer('');
        setChunks([]);
        try {
            const res = await fetch('/api/agent', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: query })
            });
            const data = await res.json();
            setAnswer(data.answer || '');


            // If RAG was used, show retrieved chunks (bonus)
            const rag = (data.toolOutputs || []).find(t => t.name === 'rag_search');
            if (rag && rag.output && rag.output.chunks) setChunks(rag.output.chunks);
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }


    return (
        <div style={{ maxWidth: 720, margin: '40px auto', fontFamily: 'system-ui, Arial' }}>
            <h1>Mini Agent</h1>
            <p>Ask a question about your docs, a balance by user id, or anything.</p>
            <div style={{ display: 'flex', gap: 8 }}>
                <input
                    style={{ flex: 1, padding: 12, fontSize: 16 }}
                    placeholder="Type your question..."
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && send()}
                />
                <button onClick={send} disabled={loading || !query.trim()}>
                    {loading ? 'Thinking…' : 'Ask'}
                </button>
            </div>


            {error && <p style={{ color: 'crimson' }}>{error}</p>}


            {answer && (
                <div style={{ marginTop: 24 }}>
                    <h3>Answer</h3>
                    <div style={{ whiteSpace: 'pre-wrap', background: '#f7f7f7', padding: 12, borderRadius: 8 }}>{answer}</div>
                </div>
            )}


            {chunks.length > 0 && (
                <div style={{ marginTop: 24 }}>
                    <h3>Retrieved Chunks</h3>
                    <ol>
                        {chunks.map((c, i) => (
                            <li key={i} style={{ marginBottom: 12 }}>
                                <div style={{ fontSize: 12, opacity: 0.7 }}>score: {c.score?.toFixed?.(3)}</div>
                                <div style={{ whiteSpace: 'pre-wrap' }}>{c.content}</div>
                                {c.metadata?.source && (
                                    <div style={{ fontSize: 12, opacity: 0.7 }}>source: {c.metadata.source}</div>
                                )}
                            </li>
                        ))}
                    </ol>
                </div>
            )}
        </div>
    );
}