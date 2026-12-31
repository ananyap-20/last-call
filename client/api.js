export async function request(token, path, body, method = 'POST', etag) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (etag) headers['If-None-Match'] = etag;
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch('/api/' + path, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(18000),
    cache: 'no-store',
  });
  if (res.status === 304) return null;
  if (!res.ok)
    throw Object.assign(
      new Error(
        (await res.json().catch(() => null))?.error?.message || 'The server could not complete this request.',
      ),
      { status: res.status },
    );
  if (path.endsWith('/audio')) return res.blob();
  const data = await res.json();
  return path === 'sync' ? { data, etag: res.headers.get('etag') } : data;
}
export const values = (form) =>
  Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
export const pretty = (s) => s?.replaceAll('_', ' ').replace(/^./, (v) => v.toUpperCase());
export const time = (s) =>
  s ? new Date(s).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Time unknown';
export const needs = ['evacuation', 'medical', 'food', 'water', 'shelter', 'other'];
export const modes = ['van', 'foot', 'boat', 'unknown'];
export function newReport(fields, audio) {
  const now = new Date().toISOString();
  const { now: current, ...data } = fields;
  data.eventId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  data.clientSentAt = now;
  if (current) data.observedAt = now;
  if (!audio) return data;
  const form = new FormData();
  for (const [k, v] of Object.entries(data)) form.append(k, v);
  form.append('audio', audio, 'message.wav');
  return form;
}
