/* Checks the setup and says what is wrong in plain words. Never prints the API key. */
const { LLM_BASE_URL: base, LLM_API_KEY: key, LLM_MODEL: model, LLM_REASONING_EFFORT: effort } = process.env;
const say = (ok: boolean, text: string) => console.log(`${ok ? 'OK  ' : 'FIX '} ${text}`);

say(Number(process.versions.node.split('.')[0]) >= 22, `Node ${process.versions.node} (needs 22 or newer)`);
say(!!base, 'LLM_BASE_URL is set');
say(!!key, 'LLM_API_KEY is set');
say(!!model, `LLM_MODEL is ${model || 'missing'}`);
if (!base || !key || !model) process.exit(1);

const url = base.replace(/\/$/, '');
const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };

async function attempt(name: string): Promise<boolean> {
  const started = Date.now();
  try {
    const res = await fetch(`${url}/chat/completions`, {
      method: 'POST', headers, signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({ model: name, messages: [{ role: 'user', content: 'Say hi' }],
        ...(effort && { reasoning_effort: effort }) }),
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    say(res.ok, `${name}: HTTP ${res.status} in ${seconds}s`);
    if (!res.ok) console.log('     ', (await res.text()).replaceAll(key!, '***').slice(0, 300));
    return res.ok;
  } catch (error: any) {
    say(false, `${name}: ${error.name} ${error.cause?.code ?? ''}. Check the internet, or try a phone hotspot.`);
    return false;
  }
}

console.log('\nAsking the model (up to 45 seconds)...');
if (!await attempt(model)) {
  const list: any = await fetch(`${url}/models`, { headers, signal: AbortSignal.timeout(20_000) })
    .then((r) => r.json()).catch(() => null);
  const ids: string[] = (list?.data ?? []).map((m: any) => String(m.id).replace(/^models\//, ''));
  const flash = ids.filter((id) => /flash/.test(id) && !/image|tts|audio|live|embed/.test(id));
  if (flash.length) console.log(`\nModels your key can use:\n  ${flash.join('\n  ')}\nPut one in LLM_MODEL and run again.`);
  console.log('\nThe app still works meanwhile: chat falls back to Safe Mode.');
}
process.exit(0);
