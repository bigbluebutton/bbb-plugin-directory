// Reads: catalog.json (--catalog). Writes: the static showcase for GitHub Pages (--out): index, one page per plugin, a copy of the catalog.
// Minimal upkeep: only fixes of visible defects, no new feature, no test, no data format of its own.
// Fails: when the catalog file is missing or is not JSON.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const escapeHtml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const STATUS_LABEL = { production: 'Official', discontinued: 'Discontinued (no security fixes)', archived: 'Archived' };

const REPO = process.env.GITHUB_REPOSITORY ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}` : 'https://github.com/bigbluebutton/bbb-plugin-directory';
const shortName = (id) => id.replace(/^bbb-plugin-/, '');
const title = (id) => shortName(id).split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const short = (hash) => `${hash.slice(0, 6)}…${hash.slice(-6)}`;
const configSnippet = (entries) => `pluginManifests=${JSON.stringify(entries)}`;

// Install has at most 3 tabs (Pinned, Per BBB version, Per SDK line); each tab's panel and label are matched by id.
const tabRule = (selector) => [0, 1, 2].map(selector).join(', ');
const STYLE = `
:root { color-scheme: light dark; --bg: #f5f6f8; --card: #fff; --text: #111827; --muted: #6b7280; --border: #e5e7eb; --accent: #1d5fd1; --ok: #15803d; --code: #0f172a; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --card: #161b22; --text: #e6edf3; --muted: #8b949e; --border: #30363d; --accent: #58a6ff; --ok: #3fb950; --code: #010409; } }
* { box-sizing: border-box; }
body { font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; background: var(--bg); color: var(--text); }
a { color: var(--accent); text-decoration: none; }
.top { background: var(--card); border-bottom: 1px solid var(--border); }
.top div, main, footer { max-width: 1240px; margin: 0 auto; padding: 1rem 1.25rem; }
.top div { display: flex; flex-wrap: wrap; gap: .5rem 1.5rem; align-items: center; }
.top .brand { color: var(--text); font-weight: 700; margin-right: auto; }
.muted { color: var(--muted); }
h1 { font-size: 2.2rem; margin: .3rem 0; }
h2 { font-size: 1.3rem; margin: 0 0 1rem; }
.head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 1rem; }
.meta span { margin-right: 1.2rem; }
.label { font-size: .75rem; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
.chip, .badge { display: inline-block; border: 1px solid var(--border); border-radius: 999px; padding: .1rem .7rem; margin: .2rem .3rem 0 0; font-size: .85rem; background: var(--card); }
.badge.status { vertical-align: middle; font-size: .8rem; }
.badge.status.ok { color: var(--ok); border-color: var(--ok); }
.grid { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 1.5rem; margin-top: 1.5rem; align-items: start; }
@media (max-width: 900px) { .grid { grid-template-columns: minmax(0, 1fr); } }
.box { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 1.3rem; margin-bottom: 1.5rem; min-width: 0; }
.tabs > input { position: absolute; opacity: 0; }
.tablist { display: inline-flex; flex-wrap: wrap; gap: .2rem; background: var(--bg); padding: .25rem; border-radius: 10px; }
.tablist > label { display: inline-block; padding: .45rem .9rem; border-radius: 8px; cursor: pointer; color: var(--muted); }
.tabs > .panel { display: none; padding: .8rem 0 0; }
${tabRule((k) => `#tab${k}:checked ~ #panel${k}`)} { display: block; }
${tabRule((k) => `#tab${k}:checked ~ .tablist > label[for=tab${k}]`)} { background: var(--card); color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.15); }
${tabRule((k) => `#tab${k}:focus-visible ~ .tablist > label[for=tab${k}]`)} { outline: 2px solid var(--accent); outline-offset: 2px; }
.url { display: flex; gap: .5rem; align-items: center; border: 1px solid var(--border); border-radius: 8px; padding: .5rem .5rem .5rem .8rem; }
.url code { flex: 1; min-width: 0; overflow-wrap: anywhere; }
button { font: inherit; font-size: .9rem; padding: .3rem .8rem; border: 1px solid var(--border); border-radius: 6px; background: var(--card); color: var(--text); cursor: pointer; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .85rem; }
pre.config { background: var(--code); color: #e6edf3; padding: 1rem; border-radius: 8px; white-space: pre-wrap; overflow-wrap: anywhere; overflow-x: hidden; }
.rows div { display: flex; justify-content: space-between; padding: .55rem 0; border-bottom: 1px solid var(--border); }
.rows div:last-child { border-bottom: 0; }
dl dt { color: var(--muted); font-size: .9rem; margin-top: .7rem; } dl dd { margin: 0; overflow-wrap: anywhere; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: .85rem; }
th, td { border-bottom: 1px solid var(--border); text-align: left; padding: .55rem .45rem; white-space: nowrap; }
input[type=search] { width: 100%; padding: .6rem .8rem; font-size: 1rem; border: 1px solid var(--border); border-radius: 8px; margin: 1rem 0; background: var(--card); color: var(--text); }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 1rem; list-style: none; padding: 0; }
.cards .box { margin: 0; } .cards h2 { font-size: 1.1rem; margin: 0 0 .3rem; }
`;

function page({ title: pageTitle, body, rootPath }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(pageTitle)}</title>
<link rel="stylesheet" href="${rootPath}style.css">
</head>
<body>
<nav class="top"><div><a class="brand" href="${rootPath}index.html">BBB Plugin Directory</a>
<a href="${rootPath}index.html">Catalog</a> <a href="${REPO}/issues/new?template=plugin-request.yml">Submit a plugin</a>
<a href="${REPO}#publishing-a-version-plugin-maintainers">Publishing guide</a> <a href="${REPO}">GitHub</a></div></nav>
<main>
${body}
</main>
<footer class="muted">Official plugins, built and published by the directory CI. Generated from <a href="${rootPath}catalog.json">catalog.json</a>.</footer>
</body>
</html>
`;
}

function card(plugin) {
  const latest = plugin.versions[0];
  const badges = [`<span class="badge">${escapeHtml(STATUS_LABEL[plugin.status] ?? plugin.status)}</span>`];
  if (latest) badges.push(`<span class="badge">v${escapeHtml(latest.version)}</span>`);
  for (const route of plugin.perBbbVersion) badges.push(`<span class="badge">BBB ${escapeHtml(route.bbb)}</span>`);
  return `<li class="card box" data-search="${escapeHtml(`${plugin.id} ${plugin.name} ${plugin.description}`.toLowerCase())}">
<h2><a href="plugins/${escapeHtml(plugin.id)}.html">${escapeHtml(title(plugin.id))}</a></h2>
<div>${badges.join('')}</div>
<p>${escapeHtml(plugin.description)}</p>
</li>`;
}

function indexPage(catalog) {
  const listed = catalog.plugins.filter((p) => p.status !== 'archived');
  const body = `<h1>Official plugins</h1>
<input type="search" id="search" placeholder="Search plugins" aria-label="Search plugins">
<p class="muted" id="count">${listed.length} plugin(s)</p>
<ul class="cards" id="plugins">
${listed.map(card).join('\n')}
</ul>
<script>
const input = document.getElementById('search');
const cards = [...document.querySelectorAll('#plugins .card')];
const count = document.getElementById('count');
input.addEventListener('input', () => {
  const terms = input.value.toLowerCase().split(/\\s+/).filter(Boolean);
  let shown = 0;
  for (const card of cards) {
    const match = terms.every((t) => card.dataset.search.includes(t));
    card.hidden = !match;
    if (match) shown++;
  }
  count.textContent = shown + ' plugin(s)';
});
</script>`;
  return page({ title: 'BigBlueButton Plugin Directory', body, rootPath: '' });
}

function pluginPage(plugin, catalog) {
  const latest = plugin.versions[0];
  const base = catalog.baseUrl.replace(/\/+$/, '');
  const stable = plugin.status === 'production';
  const tabs = [
    latest && plugin.status !== 'archived' && ['Pinned version (recommended)', latest.manifestUrl, [{ url: latest.manifestUrl, checksum: latest.manifestSha256 }],
      `This exact version. The server refuses the manifest if its sha256 differs from <code>checksum</code>.`],
    stable && plugin.perBbbVersion.length && ['Per BBB version', `${base}/bbb/%%BBB_MAIN_VERSION%%/${plugin.id}/manifest.json`, null,
      'Follows your BBB version: bbb-web fills <code>%%BBB_MAIN_VERSION%%</code> and the directory serves the newest version compatible with the newest release of that line.'],
    stable && plugin.perSdkLine.length && ['Per SDK line', `${base}/sdk/%%HTML5_PLUGIN_SDK_MAIN_VERSION%%/${plugin.id}/manifest.json`, null,
      'Follows the plugin SDK line of your server: bbb-web fills <code>%%HTML5_PLUGIN_SDK_MAIN_VERSION%%</code>.'],
  ].filter(Boolean);
  const install = tabs.length ? `<section class="box"><h2>Install</h2><div class="tabs">
${tabs.map((_, i) => `<input type="radio" name="tab" id="tab${i}"${i ? '' : ' checked'}>`).join('')}
<div class="tablist">${tabs.map(([name], i) => `<label for="tab${i}">${name}</label>`).join('')}</div>
${tabs.map(([, url, entries, text], i) => `<div class="panel" id="panel${i}">
<p>${text}</p>
<div class="url"><code>${escapeHtml(url)}</code><button type="button" class="copy" data-url="${escapeHtml(url)}">Copy URL</button></div>
<p>bbb-web configuration (<code>pluginManifests</code> in <code>/etc/bigbluebutton/bbb-web.properties</code>, one line)</p>
<pre class="config">${escapeHtml(configSnippet(entries ?? [{ url }]))}</pre>
${entries ? '' : '<p class="muted">Stable routes are overwritten on each deploy, so they carry no checksum. Use the pinned version to verify with sha256.</p>'}</div>`).join('\n')}
</div></section>` : '';
  const routes = [...plugin.perBbbVersion.map((r) => [`BBB ${r.bbb}`, r.version]), ...plugin.perSdkLine.map((r) => [`SDK line ${r.sdk}`, r.version])];
  const side = [
    routes.length && `<section class="box"><h2>Compatibility</h2><p class="muted">Which version each stable route serves today.</p><div class="rows">
${routes.map(([name, version]) => `<div><span>${escapeHtml(name)}</span><b>v${escapeHtml(version)}</b></div>`).join('\n')}</div></section>`,
    latest && `<section class="box"><h2>Provenance of v${escapeHtml(latest.version)}</h2><dl>
<dt>Source repository</dt><dd><a href="${escapeHtml(plugin.repository)}">${escapeHtml(plugin.repository.replace(/^https:\/\/github\.com\//, ''))}</a></dd>
<dt>Tag → commit</dt><dd><code>${escapeHtml(latest.tag)} → <a href="${escapeHtml(plugin.repository)}/tree/${escapeHtml(latest.commit)}">${escapeHtml(latest.commit.slice(0, 7))}</a></code></dd>
<dt>Built by</dt><dd>Directory CI, at the exact commit</dd></dl>
<p><a class="chip" href="${escapeHtml(latest.contractUrl)}">Download contract file</a></p></section>`,
  ].filter(Boolean).join('\n');
  const rows = plugin.versions.map((v) => `<tr><td><b>${escapeHtml(v.version)}</b></td>
<td><a href="${escapeHtml(plugin.repository)}/tree/${escapeHtml(v.commit)}"><code>${escapeHtml(v.commit.slice(0, 7))}</code></a></td>
<td><code>${escapeHtml(v.requiredSdkVersion)}</code></td>
<td><code title="${escapeHtml(v.manifestSha256)}">${escapeHtml(short(v.manifestSha256))}</code></td><td><code title="${escapeHtml(v.bundleSha256)}">${escapeHtml(short(v.bundleSha256))}</code></td>
<td><a href="${escapeHtml(v.manifestUrl)}">manifest.json</a></td><td><a href="${escapeHtml(v.contractUrl)}">Contract file</a></td></tr>`).join('\n')
    || '<tr><td colspan="7">No version published yet.</td></tr>';
  const meta = [latest && `<span>Latest <b>v${escapeHtml(latest.version)}</b></span><span>Requires SDK <b>${escapeHtml(latest.requiredSdkVersion)}</b></span>`,
    `<a href="${escapeHtml(plugin.repository)}">${escapeHtml(plugin.repository.replace(/^https:\/\//, ''))} ↗</a>`].filter(Boolean).join('');
  const body = `<p class="muted"><a href="../index.html">Catalog</a> / ${escapeHtml(shortName(plugin.id))}</p>
<div class="head"><div><h1>${escapeHtml(title(plugin.id))} <span class="badge status${stable ? ' ok' : ''}">${escapeHtml(STATUS_LABEL[plugin.status] ?? plugin.status)}</span></h1>
<p>${escapeHtml(plugin.description)}</p><p class="meta">${meta}</p></div>
<div><div class="label">Maintainers</div>${plugin.maintainers.map((m) => `<a class="chip" href="https://github.com/${escapeHtml(m)}">@${escapeHtml(m)}</a>`).join('')}</div></div>
<div class="grid"><div>
${install}
<section class="box"><div class="head"><h2>Versions</h2><span class="muted">Version folders are immutable</span></div><div class="scroll"><table>
<thead><tr><th>Version</th><th>Commit</th><th>SDK</th><th>Manifest sha256</th><th>Bundle sha256</th><th>Manifest</th><th>Provenance</th></tr></thead>
<tbody>${rows}</tbody></table></div></section>
</div><div>${side}</div></div>
<script>
for (const b of document.querySelectorAll('.copy')) b.addEventListener('click', () => navigator.clipboard.writeText(b.dataset.url).then(() => { b.textContent = 'Copied'; }, () => {}));
</script>`;
  return page({ title: `${title(plugin.id)} - BigBlueButton Plugin Directory`, body, rootPath: '../' });
}

const { values } = parseArgs({ options: { catalog: { type: 'string', default: 'out/catalog.json' }, out: { type: 'string', default: 'out/site' } } });
const catalog = JSON.parse(readFileSync(values.catalog, 'utf8'));
mkdirSync(join(values.out, 'plugins'), { recursive: true });
writeFileSync(join(values.out, 'style.css'), STYLE.trimStart());
writeFileSync(join(values.out, 'index.html'), indexPage(catalog));
writeFileSync(join(values.out, 'catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`);
writeFileSync(join(values.out, '.nojekyll'), '');
for (const plugin of catalog.plugins) writeFileSync(join(values.out, 'plugins', `${plugin.id}.html`), pluginPage(plugin, catalog));
console.log(`Showcase written to ${values.out} (${catalog.plugins.length} plugin page(s))`);
