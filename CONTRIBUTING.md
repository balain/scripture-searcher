# Contributing to Scripture Reader

Thanks for helping. This guide covers setting up, the project's conventions, and what a good pull request looks like.

## Getting set up

1. Install Node.js 22.16 or later. Earlier versions of `node:sqlite` lack full-text search (FTS5). There is nothing to `npm install`.
2. Get a copy of the Bible database and put it at `data/bcv.db`, or point `BIBLE_DB_PATH` at it. The repository doesn't include it because it holds licensed texts. You need it to run the server, but not to run the tests.
3. Start the server with `node server.js` and open <http://127.0.0.1:3000>.
4. Turn on the secret scan that runs before each commit, as described in [Secret scanning](#secret-scanning).

If your checkout is on a network share (SMB, NFS), timings are much slower than on a local disk because of file locking. Benchmark against a copy of the database on a local disk.

### Secret scanning

[Gitleaks](https://github.com/gitleaks/gitleaks) checks for keys, tokens and passwords in two places: a pre-commit hook on your machine and the [Gitleaks workflow](.github/workflows/gitleaks.yml) on GitHub.

1. Install gitleaks 8.30.1 or later. On macOS, run `brew install gitleaks`. On other systems, put the binary from the [releases page](https://github.com/gitleaks/gitleaks/releases) on your `PATH`.
2. In your clone, run `git config core.hooksPath .githooks`. Git doesn't turn on a repository's hooks by itself, so do this once per clone. It replaces any hooks you keep in `.git/hooks`.

The hook scans staged changes and stops the commit if it finds a secret, or if gitleaks isn't installed. The workflow scans the full history on every pull request and every push to `main`, so it also catches commits made without the hook.

If the scan finds a real secret, remove it from the staged files and commit again. If it was already pushed, revoke it first, because deleting it from a later commit doesn't remove it from the history. For a false positive, add a `gitleaks:allow` comment on that line and say why in the pull request.

`.gitignore` excludes SQLite files (`*.sqlite`, `*.db` and their `-wal`, `-shm` and `-journal` companions) everywhere in the repository. Don't force-add them.

## Ground rules

- **No dependencies, no build step.** The web client is plain HTML, CSS and JavaScript, loaded as-is by the browser. The server uses only Node's standard library, including `node:sqlite`. Open an issue before proposing a package or a bundler.
- **The Bible database is read-only.** The server opens it read-only with exclusive locking. Nothing may write it at runtime. Derived data, such as the cross-language index, goes in a separate sidecar file built offline.
- **Specs come first.** `docs/app-spec.md` and the other files in `docs/` describe how the app behaves. When you change behavior, an HTTP response or the SQLite contract, update the spec in the same pull request.
- **Keep the web and iOS clients in step.** `reference-cases.json` is shared by the JavaScript tests and the iOS `ReferenceParserTests`. A parser change has to pass both. If you change a feature that the iOS app mirrors, note it in the pull request even if you don't update the Swift code. The mapping is in [`ios/README.md`](ios/README.md#mapping-to-the-web-app).
- **Respect text licenses.** Don't commit Scripture text, lexicon data or databases. Code and documentation only.

## Making a change

1. Create a branch from `main`.
2. Make the change. A new browser module only has to be imported from `app.js` or one of its modules; the server finds it. Keep logic that can be tested in pure modules (as `reading-plans.js` and `reference-parser.js` do) and DOM code in the view modules.
3. Add or update tests next to the module, in `<module>.test.js`. Tests use `node:test` and `node:assert`, and they must not need `data/bcv.db`. Build a small in-memory SQLite database in the test when you need one.
4. Run `npm test` and make sure everything passes.
5. Try the change in a browser. Use the [acceptance checks](docs/app-spec.md#acceptance-checks) that touch your area, and check a phone-width window as well as a desktop one.
6. For iOS changes, run `xcodegen generate` in `ios/` and run the tests as described in [`ios/README.md`](ios/README.md).

### Code style

- Follow the style of the surrounding code: CommonJS on the server, two-space indentation, single quotes, semicolons.
- Prefer small, named functions over comments that explain what code does. Write a comment when the reason for something isn't obvious, such as the SQLite locking note in `server.js`.
- User-facing text should be short and plain. Error messages say what went wrong and what to do, such as "Enter a book and chapter first."
- Keep the page accessible. Controls need labels, dialogs return focus to what opened them, and everything works from the keyboard.

### Performance

The production target is a small VPS with 1 GB of RAM. Avoid loading whole tables into memory, use prepared statements, and measure query changes against a local copy of the database. If a change affects request latency, include before and after numbers in the pull request.

### Caching

API responses and static files use ETags, and the browser keeps an offline cache. If you change the shape of a cached response, make sure stale cached copies are ignored or migrated. Chapters saved for offline reading outlast app updates, so raise `chapterFormat` in `server.js` when chapter or interlinear responses change in shape or content for the same database. See [Compression and caching](docs/app-spec.md#compression-and-caching).

## Commits and changelog

Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages, such as `feat(reader): add a font size control` or `fix(search): preserve quoted phrases`.

After each meaningful commit, add a short entry under **Unreleased** in the [changelog](CHANGELOG.md). Link the short hash to the full GitHub commit URL in a follow-up documentation commit once the hash is final. Skip merge-only and changelog-only commits.

Follow [Keep a Changelog](https://keepachangelog.com/) and use only the categories that apply — Added, Changed, Deprecated, Removed, Fixed, and Security. Put the newest entries first in each category.

At release time, move the entries under a heading like `## [1.2.0] - YYYY-MM-DD` and leave an empty Unreleased section at the top.

## Pull requests

- Keep each pull request to one change. Split unrelated fixes out.
- Write a title that says what changes for the reader or operator, for example "Show LXX lines for Psalms with split verses".
- In the description, say what was wrong or missing, then briefly how you fixed it and how you tested it. Add screenshots for visible changes.
- Make sure `npm test` passes and the docs are updated.

## Reporting bugs and asking for features

Open a GitHub issue. For a bug, include the exact reference or search you entered, what you expected, what happened, and your browser or device. For a feature, describe the problem you want solved before the solution.

Please don't report security problems, such as a way around the Session Notes key, in a public issue. Contact the maintainer privately through GitHub first.

## License

By contributing, you agree that your contributions are licensed under the project's [MIT License](LICENSE).

## Publishing a release

Commit the Unreleased notes and push main to the gh remote. From a clean, up-to-date main checkout, run one command on demand.

- `npm run release -- patch` for fixes
- `npm run release -- minor` for new compatible features
- `npm run release -- major` for breaking changes

The command updates package.json and the iOS marketing version, dates the changelog in UTC, runs tests, commits, and pushes main and an annotated tag atomically. If the push fails, inspect the remote before retrying the same push. The iOS upload and build number remain separate.

The [Release workflow](.github/workflows/release.yml) tests stable tags matching the package and latest changelog entry on main. It publishes those notes to GitHub Releases and advances the production branch. Reserve that branch for automation. A main push alone never deploys. Rerun a failed workflow after resolving infrastructure problems.

The VPS runs a copy of [deploy.sh](scripts/deploy.sh) from outside the checkout every minute. Install updates to that copy separately. It requires a clean tracked checkout in ~/www, read access to origin, Node, curl, flock and noninteractive permission to restart myapp. It checks the tag and main ancestry, checks out the exact commit, restarts myapp, and verifies both version labels on port 3000. Inspect ~/.reader-deploy.log for the result.

A failed health check restores the prior code and records the failed commit in ~/.reader-deploy-failed. Move that file aside to retry after fixing the problem, or publish a corrective patch. For manual rollback, pause the reader-deploy cron entry before checking out an earlier tag and restarting myapp. Resume after publishing a corrective release. Code rollback does not restore databases.
