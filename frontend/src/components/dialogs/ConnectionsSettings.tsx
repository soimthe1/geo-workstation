import { useEffect, useState } from 'react';
import { HelpTip } from '@/components/layout/HelpTip';
import { api, type Connections, type ConnectionTest } from '@/api/client';
import { loadRuntimeConfig } from '@/config/runtime';

/**
 * Settings > Connections: the AI model server and the place index.
 *
 * These used to be config-file edits followed by a backend restart, which is a job for whoever
 * installed the application rather than whoever uses it. Saved values apply at once and survive a
 * restart (data/settings on the server); Reset hands control back to the config files.
 */
export function ConnectionsSettings() {
  const [form, setForm] = useState<Connections | null>(null);
  const [apiKey, setApiKey] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<Record<'ai' | 'geocoder', ConnectionTest | null>>({ ai: null, geocoder: null });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => { api.getConnections().then(setForm).catch(e => setError(String(e.message || e))); }, []);
  if (!form) return <p className="text-xs" style={{ color: 'var(--muted)' }}>{error || 'Loading connections...'}</p>;

  const ai = form.ai;
  const geo = form.geocoder;
  const setAi = (patch: Partial<Connections['ai']>) => setForm({ ...form, ai: { ...ai, ...patch } });
  const setGeo = (patch: Partial<Connections['geocoder']>) => setForm({ ...form, geocoder: { ...geo, ...patch } });
  const aiBody = { provider: ai.provider, enabled: ai.enabled, base_url: ai.base_url, model: ai.model,
    ...(apiKey !== undefined ? { api_key: apiKey } : {}) };

  const run = async (label: string, job: () => Promise<void>) => {
    setBusy(label); setError('');
    try { await job(); } catch (e: any) { setError(String(e?.message || e)); } finally { setBusy(''); }
  };
  const test = (which: 'ai' | 'geocoder') => run(`test-${which}`, async () => {
    const answer = await api.testConnection(which === 'ai' ? { ai: aiBody } : { geocoder: geo });
    setResult(r => ({ ...r, [which]: answer }));
  });
  const save = () => run('save', async () => {
    setForm(await api.saveConnections({ ai: aiBody, geocoder: geo }));
    setApiKey(undefined);
    await loadRuntimeConfig();   // the search box and the AI panel read it
  });
  const reset = () => run('reset', async () => {
    await api.resetConnections();
    setForm(await api.getConnections());
    setResult({ ai: null, geocoder: null });
    await loadRuntimeConfig();
  });

  const Result = ({ r }: { r: ConnectionTest | null }) => r && (
    <p className="text-2xs" role="status" style={{ color: r.ok ? 'var(--friendly, #3a8f5c)' : 'var(--danger)' }}>
      {r.ok ? 'OK - ' : 'Not working - '}{r.detail}
    </p>
  );

  return (
    <div className="space-y-3" data-testid="connections">
      <div className="flex items-center gap-2">
        <span className="label" style={{ margin: 0 }}>Connections</span>
        <HelpTip label="About connections" title="Connections">
          <p>Where this installation finds its AI model server and its place index. <b>Test</b> tries
            the values in the form without saving them.</p>
          <p><b>Save</b> applies them immediately, for everyone using this server, and they survive a
            restart. <b>Reset</b> removes what was saved here, so config/config.yaml applies again.</p>
          <p>Both are optional: without a model the Scenario Studio still drafts a plan by hand, and
            without a place index the search box finds layers, bookmarks and coordinates.</p>
        </HelpTip>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold">AI model server (Scenario Studio)</legend>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={ai.enabled} onChange={e => setAi({ enabled: e.target.checked })}/> Use an AI model
        </label>
        <div className="grid grid-cols-[110px_1fr] gap-2 items-center">
          <span className="text-xs">Server type</span>
          <select className="input" value={ai.provider} onChange={e => setAi({ provider: e.target.value as 'ollama' | 'openai' })}>
            <option value="ollama">Ollama</option>
            <option value="openai">OpenAI-compatible (vLLM, OpenAI, ...)</option>
          </select>
          <span className="text-xs">Address</span>
          <input className="input" value={ai.base_url} placeholder={ai.provider === 'ollama' ? 'http://localhost:11434' : 'https://host/v1'}
            onChange={e => setAi({ base_url: e.target.value })}/>
          <span className="text-xs">Model</span>
          <input className="input" value={ai.model} placeholder="e.g. qwen3-coder:30b" list="connection-models"
            onChange={e => setAi({ model: e.target.value })}/>
          <span className="text-xs">API key</span>
          <input className="input" type="password" autoComplete="off" value={apiKey ?? ''}
            placeholder={ai.has_api_key ? 'saved - type to replace' : 'only if the server needs one'}
            onChange={e => setApiKey(e.target.value)}/>
        </div>
        <datalist id="connection-models">{(result.ai?.models ?? []).map(m => <option key={m} value={m}/>)}</datalist>
        <button type="button" className="tool-button" disabled={!!busy} onClick={() => void test('ai')}>
          {busy === 'test-ai' ? 'Testing...' : 'Test'}
        </button>
        <Result r={result.ai}/>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-xs font-semibold">Place index (search box)</legend>
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={geo.enabled} onChange={e => setGeo({ enabled: e.target.checked })}/> Use place search
        </label>
        <input className="input" value={geo.url} placeholder="http://geocoder-host:8080" onChange={e => setGeo({ url: e.target.value })}/>
        <button type="button" className="tool-button" disabled={!!busy} onClick={() => void test('geocoder')}>
          {busy === 'test-geocoder' ? 'Testing...' : 'Test'}
        </button>
        <Result r={result.geocoder}/>
      </fieldset>

      <div className="flex items-center gap-2">
        <button type="button" className="tool-button active" disabled={!!busy} onClick={() => void save()}>
          {busy === 'save' ? 'Saving...' : 'Save'}
        </button>
        {form.saved_in_ui && (
          <button type="button" className="tool-button" disabled={!!busy} onClick={() => void reset()}>Reset to config files</button>
        )}
      </div>
      {error && <p className="text-2xs" role="alert" style={{ color: 'var(--danger)' }}>{error}</p>}
    </div>
  );
}
