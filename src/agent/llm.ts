export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  extra_content?: unknown; // some providers require this to be sent back unchanged
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface Usage { prompt: number; completion: number; }

export type Llm = (
  messages: Message[], tools: object[], onText: (delta: string) => void,
) => Promise<{ message: Message; usage: Usage }>;

/** Any OpenAI-compatible chat endpoint: Gemini, Groq, OpenRouter and others. */
export function llmFromEnv(env = process.env): Llm | null {
  const { LLM_API_KEY: key, LLM_BASE_URL: base, LLM_MODEL: model } = env;
  if (!key || !base || !model) return null;

  // Give up only when the provider goes silent, not while a long reply is still streaming.
  const idleMs = Number(env.LLM_TIMEOUT_MS || 25_000);

  return async (messages, tools, onText) => {
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => abort.abort(new Error(`No reply from the model for ${idleMs / 1000}s`)), idleMs);
    };
    const request = () => fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages, tools, temperature: 0.2, stream: true,
        stream_options: { include_usage: true },
        ...(env.LLM_REASONING_EFFORT && { reasoning_effort: env.LLM_REASONING_EFFORT }) }),
      signal: abort.signal,
    });
    alive();
    let response = await request();
    for (let attempt = 1; (response.status === 429 || response.status >= 500) && attempt <= Number(env.LLM_RETRIES || 1); attempt++) {
      const wait = Number(response.headers.get('retry-after')) || attempt * 5;
      await new Promise((r) => setTimeout(r, Math.min(wait, 10) * 1000));
      alive();
      response = await request();
    }
    if (!response.ok || !response.body) {
      throw new Error(`Model request failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
    }

    let content = '';
    let buffer = '';
    const calls: ToolCall[] = [];
    const usage: Usage = { prompt: 0, completion: 0 };
    const decoder = new TextDecoder();

    for await (const chunk of response.body) {
      alive();
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
        const data = JSON.parse(line.slice(5));
        if (data.usage) {
          usage.prompt = data.usage.prompt_tokens ?? 0;
          usage.completion = data.usage.completion_tokens ?? 0;
        }
        const delta = data.choices?.[0]?.delta;
        if (delta?.content) {
          content += delta.content;
          onText(delta.content);
        }
        for (const part of delta?.tool_calls ?? []) {
          // A new id starts a new call; fragments without one extend the current call.
          let call = part.index !== undefined ? calls[part.index]
            : part.id ? calls.find((c) => c.id === part.id) : calls.at(-1);
          if (!call) {
            call = { id: part.id ?? `call_${calls.length}`, type: 'function', function: { name: '', arguments: '' } };
            calls[part.index ?? calls.length] = call;
          }
          call.function.name ||= part.function?.name ?? '';
          call.function.arguments += part.function?.arguments ?? '';
          if (part.extra_content) call.extra_content = part.extra_content;
        }
      }
    }
    clearTimeout(timer);
    const made = calls.filter(Boolean);
    if (!content && !made.length) throw new Error('The model returned an empty reply.');
    return {
      usage,
      message: { role: 'assistant', content: content || null, ...(made.length && { tool_calls: made }) },
    };
  };
}
