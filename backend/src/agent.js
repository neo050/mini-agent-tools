import OpenAI from 'openai';
import { ragSearch } from './tools/rag.js';
import { getBalance } from './tools/db.js';

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });


export const tools = [
    {
        type: "function",
        function: {
            name: "rag_search",
            description:
                "Run ONLY for questions that EXPLICITLY reference the internal policy/report corpus (e.g., Supplier Code of Conduct, Standards of Business Conduct, Privacy Statement, Global Human Rights Statement, Anti-Corruption Policy, Accessibility, Environmental Sustainability Report). Do NOT use for general knowledge or open-web questions.",
            parameters: {
                type: "object",
                properties: {
                    query: {
                        type: "string",
                        description:
                            "Verbatim sub-question about the corpus. Must include a phrase that ties it to the corpus or one of the listed documents."
                    },
                    k: {
                        type: "integer",
                        description: "Top-K results (1–10). Default 8.",
                        minimum: 1,
                        maximum: 10,
                        default: 8
                    },
                    reason: {
                        type: "string",
                        description:
                            "One sentence explaining WHY this sub-question requires corpus lookup (e.g., 'User asked \"According to the Global Human Rights Statement...\"')."
                    }
                },
                required: ["query"]
            }
        }
    },

    {
        type: "function",
        function: {
            name: "get_balance",
            description:
                "Fetch an account balance by user id. Call ONLY if the user EXPLICITLY asks for 'account balance' AND supplies a user id.",
            parameters: {
                type: "object",
                properties: {
                    userId: {
                        type: "string",
                        description: "Numeric ID of the user (e.g., '123').",
                        pattern: "^[0-9]+$"
                    },
                    reason: {
                        type: "string",
                        description:
                            "One sentence justification proving the user explicitly asked for a balance by id."
                    }
                },
                required: ["userId"]
            }
        }
    }
];



const SYSTEM = `
SYSTEM (router)

You are a routing-and-answering agent.

For every user message:
1) If there are multiple questions, split to q1, q2, … with minimal rephrasing.

2) For each sub-question, decide in this strict order:
   a) get_balance → ONLY if the user explicitly asks for an account balance by user id AND provides the id.
   b) rag_search → ONLY if the sub-question explicitly references the internal corpus or one of these docs:
      Supplier Code of Conduct, Standards of Business Conduct, Privacy Statement, Global Human Rights Statement,
      Anti-Corruption Policy, Accessibility, Environmental Sustainability Report.
   c) Answer directly → If no tool matches, answer from your general knowledge clearly and concisely.
   d) “I don’t know.” → Only if the answer is genuinely unknown or requires external tools/data you don’t have.

Hard rules:
- NEVER call a tool “just in case”.
-  If the question is generic/out-of-corpus (e.g., “How to make cheesecake?”), DO NOT call any tool; ANSWER DIRECTLY.
- If you call rag_search, do not use knowledge outside the returned chunks in that sub-answer.

Output policy:
- Keep answers short and clear.
- If multiple sub-answers exist, label them Q1, Q2, …
- If you did not call rag_search, do not include sources.


`


const SYSTEMRAG = `
SYSTEM (RAG-only)
Use ONLY the rag_search tool’s returned chunks.
- If none of the chunks clearly answer the question, reply: “The documents do not provide this information.”
- Synthesize from the chunks only. Do not add prior knowledge.

Answer format:
1) 2–4 concise sentences answering the question.
2) 2–4 bullets with key supporting facts.
3) “Sources:” list with file name + page number from the chunk metadata.
`;


export async function runAgent(userMessage) {
    const messages = [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: userMessage }
    ];


    // First call: let the model decide whether to call tools
    let response = await openai.chat.completions.create({
        model: process.env.CHAT_MODEL || 'gpt-4o-mini',
        messages,
        tools,
        tool_choice: 'auto',
        temperature: 0,
        max_tokens: 600
    });


    const msg = response.choices[0].message;
    const toolCalls = msg.tool_calls || [];


    const toolOutputs = [];
    let usedRag = false;

    if (response.choices[0].finish_reason === 'tool_calls' && toolCalls.length) {
        messages.push(msg);

        for (const call of toolCalls) {
            const args = JSON.parse(call.function.arguments || '{}');
            let toolResult;


            if (call.function.name === 'rag_search') {
                usedRag = true;

                toolResult = await ragSearch(args.query, Number.isInteger(args.k) ? args.k : 8);
            } else if (call.function.name === 'get_balance') {
                toolResult = await getBalance(args.userId);
            } else {
                toolResult = { error: 'Unknown tool' };
            }


            toolOutputs.push({ name: call.function.name, output: toolResult });


            // messages.push({
            //     role: 'assistant',
            //     tool_calls: [
            //         {
            //             id: call.id,
            //             type: 'function',
            //             function: call.function,
            //         }
            //     ],
            //     content: msg.content || '',
            //     refusal: msg.refusal || null,
            //     annotations: msg.annotations || [],
            // });

            messages.push({
                role: 'tool',
                tool_call_id: call.id,
                name: call.function.name,
                content: JSON.stringify(toolResult)
            });



        }
        if (usedRag) {
            //if rag was used, add extra instructions
            messages.push({ role: 'system', content: SYSTEMRAG });
        }

        messages.forEach(m => console.log('\n\n\n', m, '\n\n\n'));
        console.log(`messages\n\n\n ${messages}\n\n\n`);
        // Second call: compose final answer using tool outputs
        response = await openai.chat.completions.create({
            model: process.env.CHAT_MODEL || 'gpt-4o-mini',
            messages,
            temperature: 0,
            max_tokens: 700
        });
    }


    const final = response.choices[0].message?.content || 'No response.';
    return { answer: final, toolOutputs };
}