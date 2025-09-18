import { PGVectorStore } from '@langchain/community/vectorstores/pgvector';
import { OpenAIEmbeddings } from '@langchain/openai';
import { pool } from '../db/index.js';


const embeddings = new OpenAIEmbeddings({
    apiKey: process.env.OPENAI_API_KEY,
    model: process.env.EMBEDDINGS_MODEL || 'text-embedding-3-small',
});


let vectorstore;


export async function getVectorStore() {
    if (!vectorstore) {
        vectorstore = await PGVectorStore.initialize(
            embeddings,
            {
                pool,
                tableName: process.env.PGV_TABLE || 'docs',
                columns: {
                    idColumnName: 'id',
                    contentColumnName: 'content',
                    vectorColumnName: 'embedding',
                    metadataColumnName: 'metadata',
                },
            },
            { distanceStrategy: 'cosine' }
        );
    }
    return vectorstore;
}


export async function ragSearch(query, k = 8) {
    const store = await getVectorStore();
    const results = await store.similaritySearchWithScore(query, k);

    const chunks = results.map(([doc, distance]) => ({
        id: doc.metadata?.id ?? null,
        content: doc.pageContent,
        source: doc.metadata?.source ?? doc.metadata?.pdf?.source ?? null, page: doc.metadata?.page ?? doc.metadata?.loc?.pageNumber ?? null,
        distance,
        similarity: 1 - distance, //cosine similarity = 1 - cosine distance
    }));

    return {
        query,
        chunks,
        context: chunks.map((c) => c.content).join('\n---\n'),
    };
}
