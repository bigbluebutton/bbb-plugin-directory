# BigBlueButton Plugin Directory

The official list of BigBlueButton plugins endorsed by the project. This repository builds every
official plugin centrally, publishes the files to object storage (S3-compatible) with the sha256 of
each version, and serves `catalog.json` from there. Plugins have no CD and hold no credentials: the
`publish` job of this repository holds the only write key. A showcase page is generated on GitHub Pages;
plugins and the catalog are never served from Pages.

## Installing a plugin (sysadmins)

Point BigBlueButton to a manifest URL in `/etc/bigbluebutton/bbb-web.properties` (or the
`pluginManifests` parameter of `/create`):

```properties
# Pinned (recommended for production): this exact version, refused by the server if its sha256 changed
pluginManifests=[{"url":"https://<directory>/bbb-plugin-pick-random-user/0.1.3/manifest.json","checksum":"<manifestSha256 from catalog.json>"}]
# Following your BigBlueButton line (the server fills in the placeholder)
pluginManifests=[{"url":"https://<directory>/bbb/%%BBB_MAIN_VERSION%%/bbb-plugin-pick-random-user/manifest.json"}]
```

| URL | Serves |
|---|---|
| `<id>/<version>/` | that version, never changed |
| `sdk/<line>/<id>/` | the newest version whose `requiredSdkVersion` belongs to that SDK line (`%%HTML5_PLUGIN_SDK_MAIN_VERSION%%`: the major, or `0.<minor>` below 1.0) |
| `bbb/<x.y>/<id>/` | the newest version compatible with the SDK of the **newest** release of that BigBlueButton line (`%%BBB_MAIN_VERSION%%`, e.g. `4.0`) |

Stable URLs (`sdk/`, `bbb/`) are unstable by nature: they only move forward, to newer versions, and
follow the newest release of the line. A server on an older release of the line may get a version its
`bbb-web` refuses (the reason is in the server log). In production, pin the version with `checksum`.
Only versions whose `requiredSdkVersion` starts with `^` or `~`, and that are not pre-releases, get
stable URLs; any other range is published under its own version folder only.

## The catalog

`catalog.json` at the root of the storage is regenerated on every Publish from the `contract.json`
files actually stored. Consumers must ignore fields they do not know: new fields are added without notice.

```json
{ "schemaVersion": 1, "generatedAt": "2026-12-01T00:00:00.000Z", "baseUrl": "https://<directory>",
  "plugins": [{ "id": "bbb-plugin-pick-random-user", "name": "BbbPluginPickRandomUser",
    "repository": "https://github.com/bigbluebutton/bbb-plugin-pick-random-user", "description": "...",
    "status": "production", "maintainers": ["GuiLeme"],
    "versions": [{ "version": "0.1.3", "commit": "<40 hex>", "tag": "v0.1.3", "requiredSdkVersion": "^1.0.0-beta.2",
      "manifestUrl": "...", "contractUrl": "...", "manifestSha256": "...", "bundleSha256": "..." }],
    "perBbbVersion": [{ "bbb": "4.0", "version": "0.1.3", "manifestUrl": "..." }],
    "perSdkLine": [{ "sdk": "1", "version": "0.1.3", "manifestUrl": "..." }] }] }
```

Each version folder holds the build output, the manifest and `contract.json` (repository, commit, tag,
sha256 of every file, build image, directory commit and run). A version is published if and only if its
`contract.json` exists; it is uploaded last.

## Asking for a plugin to become official

Open a "Plugin request" issue. The committee reviews security, duplication with official plugins and
narrow scope. If accepted, a directory maintainer adds `plugins/<id>/` in a reviewed PR, where `<id>`
is the repository name (`bbb-plugin-<name>`):

```
plugins/<id>/plugin.json        name (as in the manifest), repository, description, status (production publishes)
plugins/<id>/maintainers.json   { "maintainers": ["<github login>"] }: who may publish versions (code owners only)
plugins/<id>/release.json       { "version", "commit" }: the version to publish
plugins/<id>/history.json       { "releases": [{ "version", "commit" }, ...] }: every version requested, oldest first; the last is release.json
```

The plugin repository must have `package-lock.json` and an `npm run build-bundle` script that writes to
`dist/` without network and without install scripts. Its `manifest.json` must carry `name` and `version`,
a `requiredSdkVersion` range the server accepts, paths relative to itself, and no
`javascriptEntrypointIntegrity`.

## Publishing a version (plugin maintainers)

1. Create the tag `v1.2.3` (or `1.2.3`) in the plugin repository.
2. Open a PR titled `deploy: <id> 1.2.3` that changes **only** two files: `plugins/<id>/release.json`
   becomes `{ "version": "1.2.3", "commit": "<full commit hash the tag points to>" }`, and the same
   object is added at the end of the `releases` list of `plugins/<id>/history.json`.
3. The `verify-build` check builds that commit without credentials, exactly as it will be published.
4. The bot merges the PR when: the title starts with `deploy:`; it changes two files, the
   `release.json` and `history.json` of one plugin, and no `maintainers.json`; the version is semver and
   the commit 40 lowercase hex; the last entry of `history.json` is the new `release.json`, the entries
   already on `main` are unchanged and none of them has that version; the plugin is `production`; you
   are in `maintainers.json` on `main`; the tag points to the commit; `verify-build` passed. It merges
   at the head it checked.
   Otherwise it explains why in a comment, and a directory maintainer reviews the PR. It runs again on
   every push to the PR.
5. Publish builds the version again at that commit, uploads it, moves the stable URLs, regenerates the
   catalog and checks the manifest and bundle sha256 over the public URL.

A published version never changes: publish a new version instead.

`history.json` records every deploy request that was merged, published or not: Publish builds every
entry that has no `contract.json` in the storage yet, so a failed Publish is retried on the next run. If
the tag of an old entry is removed or moved, Publish fails on that entry and says so; if that was on
purpose, delete the entry in a PR (a directory maintainer reviews it). Nothing is removed from the
storage. Removing the last entry also means setting `release.json` to the entry before it.

## How it works

| Workflow | When | What | Credential |
|---|---|---|---|
| CI | every PR and push | `scripts/validate.js` and the tests | none |
| Verify build | PRs changing a `release.json` | `scripts/build.js` at the requested version and commit; check `verify-build` | none |
| Bot - merge deploy requests | end of CI or Verify build | `scripts/bot.js`: checks, merge, dispatches Publish | `GITHUB_TOKEN` |
| Publish | dispatched by the bot, push to `main` under `plugins/`, by hand | `plan` -> `build` -> `publish` -> `pages` | bucket key in `publish` only |

- `plan`: `build.js --plan` asks the public URL which `history.json` entries have no `contract.json`
  yet; nothing to build skips `build`.
- `build`: one job per missing version, at the commit of its `history.json` entry, whose tag must still
  point to that commit. The plugin is fetched at the commit (never the tag), its dependencies installed
  with `--ignore-scripts`, and `build-bundle` run in a container without network, capabilities or
  credentials.
- `publish`: idempotent. A version with `contract.json` is skipped. A version folder without
  `contract.json` (interrupted upload) fails with the instruction to delete it and run again. So a
  version whose whole folder was removed from the storage is built again from `history.json` and
  uploaded; a version that lost only its `contract.json` is built again on every run and refused until
  someone deletes its folder. Stable URLs are recomputed from the storage on every run (manifest
  written last, leftovers removed after).
  The SDK of each BigBlueButton line is read from the newest tag of the line (stable before
  pre-release, from 3.0 on) in `bigbluebutton/bigbluebutton`; if GitHub cannot be read, nothing is written.
- `pages`: the showcase, generated from the same catalog. Minimal upkeep: fixes of visible defects only,
  no new feature, no test of its own, no data format of its own (it reads `catalog.json`).

Nothing runs on a schedule: a new BigBlueButton release, or a change made directly in the storage
(such as a version removed from it, built again as described in `publish`), shows up on the next
Publish (run it by hand). If the bot merged a PR but failed to dispatch Publish, run Publish by hand. A
red Publish is safe to run again.

## Setting up (directory maintainers)

- Team `@bigbluebutton/plugin-directory-maintainers` with write access: the code owner of everything
  except `plugins/*/release.json` and `plugins/*/history.json` (`.github/CODEOWNERS`).
- Ruleset on `main`: pull request with **0 required approvals** and **Require review from Code
  Owners** (deploy PRs touch only unowned files; anything else needs a maintainer); required check
  `test`; no force push or deletion. `GITHUB_TOKEN` must be allowed to write (the bot merges with it).
- Bucket readable by anyone, with CORS allowing `GET` and `HEAD` from any origin, and a key restricted
  to it. The CI never rewrites a version folder that has a `contract.json`.
- Settings > Pages > Source: GitHub Actions.
- Actions variables: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_PREFIX` (optional folder),
  `S3_FORCE_PATH_STYLE` (`true` only if the provider needs it), `S3_OBJECT_ACL` (`public-read`, or empty
  with a public bucket policy), `PUBLIC_BASE_URL` (public HTTPS address of the prefix). Secrets:
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. Pull requests from forks never get the secrets; anyone
  with write access could, so keep that group small.

## Development

Node.js 24, no dependencies. `npm test` runs `scripts/*.test.js`; `node scripts/validate.js` checks the
plugin folders (including that `release.json` is the last entry of `history.json`). Publishing uses the
`aws` CLI of the runner.

Code rules:

- Every script opens with at most 3 comment lines: what it reads, what it writes, when it fails.
- No module is shared between scripts, except `scripts/semver.js`, the port of the server's
  `SemverRange`, imported by the scripts that read versions or ranges. Small duplication (the tag lookup in `build.js`
  and `bot.js`, the `contract.json` path) is accepted on purpose.
- Tests cover what decides without a human: the bot's `decide()` and the semver rules.
