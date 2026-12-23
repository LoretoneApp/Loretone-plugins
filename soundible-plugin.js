// The starter for a Loretone plugin. It needs only Node 18 or newer.
// Give serve() your manifest and whichever of catalog, meta, stream, search,
// creator (author pages), rating and audience you have. search gets (type, query, context), the others (type, id, context). Each
// returns the JSON described in source-format.md, or null when it has nothing.
//
// To give people a Configure page, list your settings:
//   config: [{ key: 'token', label: 'API token', type: 'password', required: true }]
// Their answers arrive as context.config. They travel, encrypted, inside the link
// the person adds to the app, so one running plugin can serve many people.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

/** The part of a shared item id: "H. G. Wells" -> "h-g-wells". */
const slug = (text) =>
  String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const cors = (extra = {}) => ({ 'Access-Control-Allow-Origin': '*', ...extra });

/** The key that encrypts settings: SECRET, or one made once and kept in a file. */
function secretKey() {
  let secret = process.env.SECRET;
  if (!secret) {
    const file = path.join(__dirname, '.secret');
    try {
      fs.writeFileSync(file, crypto.randomBytes(32).toString('base64url'), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    secret = fs.readFileSync(file, 'utf8').trim();
  }
  return crypto.createHash('sha256').update(secret).digest();
}

/** Settings <-> the "c.…" part of a link. Changing a single character breaks it. */
function seal(key, settings) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(settings)), cipher.final()]);
  return `c.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')}`;
}

function open(key, token) {
  try {
    const bytes = Buffer.from(token.slice(2), 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
  } catch {
    return null; // not ours, altered, or made with another key
  }
}

const escape = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(response, status, title, body) {
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(`<!DOCTYPE html><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
  body{background:#0e0e10;color:#f4f4f5;font:16px system-ui,sans-serif;max-width:420px;margin:40px auto;padding:0 16px}
  label{display:block;margin:16px 0 4px}
  input{box-sizing:border-box;width:100%;padding:10px;border:1px solid #3f3f46;border-radius:8px;background:#18181b;color:inherit;font:inherit}
  button{margin-top:20px;padding:10px 20px;border:0;border-radius:8px;background:#a78bfa;color:#160a33;font:600 16px system-ui}
  .error{color:#fca5a5}
</style>
<h1>${escape(title)}</h1>${body}`);
}

function form(response, status, { manifest, fields, password, error, values = {} }) {
  const input = (f) => `<label for="${escape(f.key)}">${escape(f.label)}${f.required ? '' : ' (optional)'}</label>
<input id="${escape(f.key)}" name="${escape(f.key)}" type="${escape(f.type ?? 'text')}"
  placeholder="${escape(f.placeholder)}" value="${f.type === 'password' ? '' : escape(values[f.key])}"
  autocomplete="off"${f.required ? ' required' : ''}>`;
  const all = password
    ? [...fields, { key: '_password', label: "This plugin's password", type: 'password', required: true }]
    : fields;
  page(response, status, `Configure ${manifest.name}`, `
${error ? `<p class="error">${escape(error)}</p>` : ''}
<form method="post" action="/configure">${all.map(input).join('')}<button>Make my link</button></form>`);
}

async function readForm(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 10000) throw new Error('Too much input');
  }
  return new URLSearchParams(body);
}

/**
 * config: the settings to ask for. defaults: settings for the plain link, without
 * configuring. password: asked on the Configure page. check(settings) throws if
 * they don't work. routes(request, response, path, context) serves extra paths
 * and returns true when it has.
 */
function createPlugin({ manifest, config: fields = [], defaults, password, check, routes, ...handlers }) {
  const key = fields.length ? secretKey() : null;
  const complete = (settings) => settings && fields.every((f) => !f.required || settings[f.key]);

  async function configure(request, response) {
    const view = { manifest, fields, password };
    if (request.method !== 'POST') return form(response, 200, view);
    const sent = await readForm(request);
    const values = Object.fromEntries(fields.map((f) => [f.key, (sent.get(f.key) ?? '').trim()]));
    const fail = (error) => form(response, 400, { ...view, error, values });
    const hash = (text) => crypto.createHash('sha256').update(text).digest();
    if (password && !crypto.timingSafeEqual(hash(sent.get('_password') ?? ''), hash(password))) {
      return fail('Wrong password');
    }
    if (!complete(values)) return fail('Fill in every required field');
    try {
      await check?.(values);
    } catch (error) {
      return fail(error.message);
    }
    const protocol = request.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const link = `${protocol}://${request.headers.host}/${seal(key, values)}/manifest.json`;
    page(response, 200, 'Your link', `
<p>In Loretone, open <b>Settings</b>, then <b>Plugins</b>, choose <b>Add plugin</b> and paste this. Keep it private.</p>
<input readonly value="${escape(link)}" onfocus="this.select()">
<button onclick="navigator.clipboard.writeText(document.querySelector('input').value);this.textContent='Copied'">Copy</button>`);
  }

  return http.createServer(async (request, response) => {
    const send = (status, data) => {
      response.writeHead(status, cors({ 'Content-Type': 'application/json; charset=utf-8' }));
      response.end(JSON.stringify(data));
    };
    try {
      if (request.method === 'OPTIONS') {
        response.writeHead(204, cors({
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Range, Content-Type',
        }));
        return response.end();
      }
      const url = new URL(request.url, 'http://plugin');
      // A configured link starts with its settings: /c.…/manifest.json
      const [, token, rest] = url.pathname.match(/^\/(c\.[A-Za-z0-9_-]+)(\/.*)$/) ?? [];
      const route = rest ?? url.pathname;
      if (fields.length && route === '/configure') return await configure(request, response);

      const settings = !fields.length ? {} : token ? open(key, token) : defaults;
      const ready = !fields.length || complete(settings);
      if (token && !ready) return send(404, { error: 'This link no longer works. Configure the plugin again.' });
      const context = {
        config: settings,
        /** A link to this plugin that keeps the person's settings. */
        link: (to) => (token ? `/${token}/${to}` : `/${to}`),
      };

      if (route === '/manifest.json') {
        const search = handlers.search ? ['audiobook', 'album'] : [];
        const creators = handlers.creator ? ['audiobook'] : [];
        const ratings = handlers.rating ? ['audiobook'] : [];
        const audiences = handlers.audience ? ['audiobook'] : [];
        const full = { formatVersion: 1, catalogs: [], search, creators, ratings, audiences, ...manifest };
        if (fields.length) full.configurable = true;
        if (!ready) Object.assign(full, { catalogs: [], search: [], creators: [], ratings: [], audiences: [], configurationRequired: true });
        return send(200, full);
      }
      if (!ready) return send(404, { error: 'Configure the plugin first' });
      if (routes && (await routes(request, response, route, context))) return;

      const searched = route.match(/^\/search\/(audiobook|album|ebook)\.json$/);
      if (searched && handlers.search) {
        const query = url.searchParams.get('query') ?? '';
        return send(200, (await handlers.search(searched[1], query, context)) ?? { items: [] });
      }
      const match = route.match(/^\/(catalog|meta|stream|creator|rating|audience)\/(audiobook|album|ebook)\/([A-Za-z0-9._-]+)\.json$/);
      const [, resource, type, id] = match ?? [];
      const result = await handlers[resource]?.(type, id, context);
      if (result) return send(200, result);
      send(404, { error: 'Nothing here' });
    } catch (error) {
      console.error(error.message); // not the request: its address holds settings
      if (!response.headersSent) send(502, { error: 'The plugin failed' });
      else response.end();
    }
  });
}

function serve(plugin, port = Number(process.env.PORT) || 7000) {
  // This computer only. Set HOST=0.0.0.0 when you host it for others.
  const host = process.env.HOST || '127.0.0.1';
  const local = host === '127.0.0.1' || host === 'localhost';
  const password = process.env.PASSWORD;
  if (!local && plugin.config && !password) {
    console.error('Set PASSWORD: without it, anyone could make this plugin connect to addresses of their choosing.');
    process.exit(1);
  }
  // Settings from a file are yours alone, so the plain link is never offered to others.
  createPlugin({ ...plugin, password, defaults: local ? plugin.defaults : undefined }).listen(port, host, () => {
    const base = `http://127.0.0.1:${port}`;
    if (!plugin.config) return console.log(`Add this to Loretone: ${base}/manifest.json`);
    console.log(`Configure it at ${base}/configure`);
    if (local && plugin.defaults) console.log(`Or, with your config file: ${base}/manifest.json`);
  });
}

module.exports = { createPlugin, serve, slug };
