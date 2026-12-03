// Reads: the PR whose CI or verify-build just finished (GitHub API) and the plugin's files on main. Writes: the merge, a Publish dispatch, or one refusal comment.
// Runs on workflow_run with main checked out; nothing from the PR is checked out or executed.
// Fails: on GitHub API errors, or when a merge call returns without the PR being merged.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isValidVersion } from './semver.js';

const RELEASE_FILE = /^plugins\/(bbb-plugin-[a-z0-9]+(?:-[a-z0-9]+)*)\/release\.json$/;
const HISTORY_FILE = /^plugins\/(bbb-plugin-[a-z0-9]+(?:-[a-z0-9]+)*)\/history\.json$/;
const PENDING = [undefined, 'queued', 'in_progress', 'pending', 'waiting', 'requested'];
const MARKER = '<!-- bbb-plugin-directory-bot -->';
const sameEntry = (a, b) => a?.version === b?.version && a?.commit === b?.commit;

/** Pure decision: { action: 'merge' | 'refuse' | 'wait', pluginId, reasons }. `resolveTag(repository, version)` -> { name, commit } | null. */
export function decide({ title, files, author, base, head, headHistory, verifyBuild }, resolveTag) {
  const refuse = (...reasons) => ({ action: 'refuse', pluginId: null, reasons });
  const reasons = [];
  if (!/^deploy:\s*\S/.test(title)) reasons.push('the title must start with "deploy:" followed by a description');
  if (files.length !== 2) reasons.push(`a deploy PR changes exactly two files, plugins/bbb-plugin-<id>/release.json and plugins/bbb-plugin-<id>/history.json (this one changes ${files.length})`);
  if (files.some((f) => /(^|\/)maintainers\.json$/.test(f.filename) || /(^|\/)maintainers\.json$/.test(f.previous_filename ?? ''))) reasons.push('a deploy PR may not change a maintainers.json file');
  const releaseFile = files.find((f) => RELEASE_FILE.test(f.filename));
  const historyFile = files.find((f) => HISTORY_FILE.test(f.filename));
  const match = releaseFile && RELEASE_FILE.exec(releaseFile.filename);
  if (files.length === 2) {
    if (!releaseFile) reasons.push('the PR must change plugins/bbb-plugin-<id>/release.json');
    if (!historyFile) reasons.push('the PR must change plugins/bbb-plugin-<id>/history.json');
    if (releaseFile && historyFile && HISTORY_FILE.exec(historyFile.filename)[1] !== match[1]) reasons.push('release.json and history.json must belong to the same plugin');
    for (const f of [releaseFile, historyFile]) if (f && !['added', 'modified'].includes(f.status)) reasons.push(`${f.filename} must be added or modified, not ${f.status}`);
  }
  if (reasons.length) return refuse(...reasons);

  if (!base.plugin) return refuse('the plugin is not in the directory yet: it is admitted by a reviewed PR first');
  if (base.plugin.status !== 'production') reasons.push(`the plugin status is ${base.plugin.status}; only production plugins publish versions`);
  if (head instanceof Error) return refuse(...reasons, `release.json is not valid JSON: ${head.message}`);
  if (typeof head !== 'object' || head === null) return refuse(...reasons, 'release.json must be an object { version, commit }');
  // Format first: a malformed version, commit or history never reaches the tag lookup.
  if (!isValidVersion(head.version)) reasons.push(`release.json version ${JSON.stringify(head.version)} is not a semver version (like 1.2.3)`);
  if (!/^[0-9a-f]{40}$/.test(head.commit ?? '')) reasons.push('release.json commit must be the full commit hash (40 lowercase hex characters)');
  if (headHistory instanceof Error) reasons.push(`history.json is not valid JSON: ${headHistory.message}`);
  else if (!Array.isArray(headHistory?.releases)) reasons.push('history.json must be an object { "releases": [ { version, commit }, ... ] }');
  else {
    const previous = Array.isArray(base.history?.releases) ? base.history.releases : [];
    const kept = headHistory.releases.slice(0, -1);
    if (!sameEntry(headHistory.releases.at(-1), head)) reasons.push('the last entry of history.json must be the same { version, commit } as release.json');
    if (kept.length !== previous.length || kept.some((entry, i) => JSON.stringify(entry) !== JSON.stringify(previous[i]))) reasons.push('history.json may only gain one entry at the end: the entries already on main must stay as they are');
    if (previous.some((entry) => entry?.version === head.version)) reasons.push(`version ${head.version} is already in history.json`);
  }
  if (reasons.length) return refuse(...reasons);
  if (!base.maintainers?.maintainers?.some((login) => login.toLowerCase() === author.toLowerCase())) reasons.push(`@${author} is not listed in the plugin's maintainers.json on the main branch`);
  if (reasons.length) return refuse(...reasons);

  if (PENDING.includes(verifyBuild)) return { action: 'wait', pluginId: null, reasons: [`verify-build is ${verifyBuild ?? 'not started'}`] };
  if (verifyBuild !== 'success') reasons.push(`the verify-build check is ${verifyBuild}, not success`);
  const tag = resolveTag(base.plugin.repository, head.version);
  if (!tag) reasons.push(`the plugin repository has no tag v${head.version} (or ${head.version})`);
  else if (tag.commit !== head.commit) reasons.push(`tag ${tag.name} points to ${tag.commit}, not to the commit in release.json`);
  return reasons.length ? refuse(...reasons) : { action: 'merge', pluginId: match[1], reasons };
}

/** Peeled commit of tag v<version> or <version>, read with git ls-remote (nothing from the plugin runs). */
export function resolveTag(repository, version) {
  const names = [`v${version}`, version];
  const out = execFileSync('git', ['ls-remote', '--tags', repository, ...names.flatMap((t) => [`refs/tags/${t}`, `refs/tags/${t}^{}`])], { encoding: 'utf8' });
  const refs = Object.fromEntries(out.trim().split('\n').filter(Boolean).map((line) => line.split(/\s+/).reverse()));
  const name = names.find((t) => refs[`refs/tags/${t}`]);
  return name ? { name, commit: refs[`refs/tags/${name}^{}`] ?? refs[`refs/tags/${name}`] } : null;
}

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  const branch = process.env.DEFAULT_BRANCH || 'main';
  const api = async (method, path, body) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${process.env.GH_TOKEN}`, 'x-github-api-version': '2022-11-28' },
      body: body && JSON.stringify(body),
    });
    if (res.status === 404) return null;
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text}`);
    return text ? JSON.parse(text) : {};
  };
  const all = async (path) => {
    const items = [];
    for (let page = 1; ; page++) {
      const batch = await api('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      items.push(...(batch ?? []));
      if (!batch || batch.length < 100) return items;
    }
  };
  const file = async (fullName, path, ref) => {
    const res = await fetch(`https://api.github.com/repos/${fullName}/contents/${path}?ref=${ref}`, { headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github.raw+json' } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GET ${fullName}/${path}: HTTP ${res.status}`);
    return res.text();
  };
  const parse = (text) => { try { return JSON.parse(text); } catch (error) { return error; } };

  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  // The PR list of a workflow_run is empty for forks, so match open PRs by head sha.
  const prs = (await all(`/pulls?state=open&base=${branch}`)).filter((p) => p.head.sha === event.workflow_run?.head_sha);
  for (const pr of prs) {
    if (pr.draft || !pr.title.startsWith('deploy:')) { console.log(`PR ${pr.number}: not a deploy request`); continue; }
    const files = await all(`/pulls/${pr.number}/files`);
    const dir = files.map((f) => RELEASE_FILE.exec(f.filename)).find(Boolean)?.[0].replace(/\/release\.json$/, '');
    const baseFile = async (name) => (dir ? parse(await file(repo, `${dir}/${name}`, branch)) : null);
    const headFile = async (name) => {
      const text = dir ? await file(pr.head.repo.full_name, `${dir}/${name}`, pr.head.sha) : null;
      return text === null ? new Error(`${name} not found at the PR head`) : parse(text);
    };
    const checks = await api('GET', `/commits/${pr.head.sha}/check-runs?check_name=verify-build&filter=latest`);
    const run = (checks?.check_runs ?? []).find((r) => r.app?.slug === 'github-actions');
    const result = decide({
      title: pr.title,
      files,
      author: pr.user.login,
      base: { plugin: await baseFile('plugin.json'), maintainers: await baseFile('maintainers.json'), history: await baseFile('history.json') },
      head: await headFile('release.json'),
      headHistory: await headFile('history.json'),
      verifyBuild: run && (run.status === 'completed' ? run.conclusion : run.status),
    }, resolveTag);
    console.log(`PR ${pr.number}: ${result.action} ${result.reasons.join('; ')}`);
    if (result.action === 'wait') continue;
    if (result.action === 'refuse') {
      const body = `${MARKER}\nAutomatic merge refused:\n\n${result.reasons.map((r) => `- ${r}`).join('\n')}\n\nA directory maintainer reviews PRs that are not deploy requests.`;
      const mine = (await all(`/issues/${pr.number}/comments`)).find((c) => c.body?.includes(MARKER));
      if (!mine) await api('POST', `/issues/${pr.number}/comments`, { body });
      else if (mine.body !== body) await api('PATCH', `/issues/comments/${mine.id}`, { body });
      continue;
    }
    // `sha` makes GitHub refuse the merge if a commit arrived after the checks.
    await api('PUT', `/pulls/${pr.number}/merge`, { sha: pr.head.sha, merge_method: 'squash', commit_title: `${pr.title} (#${pr.number})` });
    if (!(await api('GET', `/pulls/${pr.number}`))?.merged) throw new Error(`PR ${pr.number}: the merge call returned but the PR is not merged`);
    // A merge made with GITHUB_TOKEN starts no workflow; a dispatch does. If this fails, run Publish by hand.
    await api('POST', '/actions/workflows/publish.yml/dispatches', { ref: branch });
    console.log(`PR ${pr.number}: merged, Publish dispatched`);
  }
}

if (process.env.GITHUB_EVENT_PATH && process.argv[1]?.endsWith('bot.js')) await main();
