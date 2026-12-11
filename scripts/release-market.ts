#!/usr/bin/env bun
/**
 * Publishes the release on origin/main to mort-market (github.com/mort-sh/mort-market), the omp marketplace that lists
 * this extension: `bun run release-market` (`--dry-run` prints the change and writes nothing).
 *
 * A release is a `version` bump in package.json that has landed on origin/main. mort-market lists the extension as a
 * `github` source pinned to a commit, mirrored by a submodule at the same commit, and omp only updates installed copies
 * when the catalog `version` changes. So this script, in a throwaway clone of mort-market:
 *   1. sets the entry's `source.sha` and `version` in .omp-plugin/marketplace.json to origin/main and its version,
 *   2. moves the plugins/omp-portkey-integration gitlink to the same commit,
 *   3. updates the README's pinned-commit row and the versions in its picture descriptions,
 *   4. runs mort-market's own gates: scripts/check-pins.sh, then scripts/screenshots.ts (needs omp on PATH),
 *   5. commits and pushes to mort-market's main, as that repository's guidelines ask.
 * It does nothing while origin/main's version is the listed one: commits between releases are not published.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MARKET = "https://github.com/mort-sh/mort-market.git";
const REPO_SLUG = "mort-sh/omp-portkey-integration";
const ENTRY = "omp-portkey-integration";
const SUBMODULE = `plugins/${ENTRY}`;
const CATALOG = ".omp-plugin/marketplace.json";

class Failure extends Error {}

function fail(message: string): never {
	throw new Failure(message);
}

/** Runs a command; fails with its output unless the exit code is in `ok`. */
function run(argv: string[], cwd: string, ok: number[] = [0]): { out: string; code: number } {
	const proc = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
	const out = proc.stdout.toString() + proc.stderr.toString();
	const code = proc.exitCode ?? -1;
	if (!ok.includes(code)) fail(`${argv.join(" ")} exited ${code}:\n${out}`);
	return { out, code };
}

type Entry = { name: string; version: string; source: { source?: string; repo?: string; sha?: string } | string };

async function release(dryRun: boolean, root: string): Promise<void> {
	const repo = join(import.meta.dir, "..");
	run(["git", "fetch", "-q", "origin", "main"], repo);
	const sha = run(["git", "rev-parse", "origin/main"], repo).out.trim();
	const version: string = JSON.parse(run(["git", "show", "origin/main:package.json"], repo).out).version;
	const short = sha.slice(0, 7);

	const market = join(root, "mort-market");
	run(["git", "clone", "-q", MARKET, market], root);

	const catalogFile = join(market, CATALOG);
	const catalogText = await Bun.file(catalogFile).text();
	const catalog: { plugins: Entry[] } = JSON.parse(catalogText);
	const entry = catalog.plugins.find(p => p.name === ENTRY);
	if (!entry)
		fail(`${ENTRY} is not in mort-market's ${CATALOG}; list it by hand first (its CLAUDE.md: "Adding a plugin")`);
	const source = entry.source;
	if (typeof source !== "object" || source.source !== "github" || source.repo !== REPO_SLUG) {
		fail(`${ENTRY} in ${CATALOG} is not a github source for ${REPO_SLUG}`);
	}

	const listedAt = source.sha?.slice(0, 7);
	if (entry.version === version) {
		console.log(
			source.sha === sha
				? `release-market: mort-market already lists ${ENTRY}@${version} at ${short}; nothing to do`
				: `release-market: mort-market lists ${ENTRY}@${version} at ${listedAt} and origin/main (${short}) is ` +
						"still that version; nothing to release until package.json's version is bumped",
		);
		return;
	}
	if (Bun.semver.order(version, entry.version) < 0) {
		fail(`origin/main is at version ${version}, older than the listed ${entry.version}`);
	}

	console.log(`release-market: ${ENTRY} ${entry.version} -> ${version}, ${listedAt} -> ${short}`);
	const previous = entry.version;
	source.sha = sha;
	entry.version = version;
	await Bun.write(catalogFile, `${JSON.stringify(catalog, null, 2)}\n`);
	run(["git", "update-index", "--cacheinfo", `160000,${sha},${SUBMODULE}`], market);

	const readmeFile = join(market, "README.md");
	const readme = await Bun.file(readmeFile).text();
	const pinRow = new RegExp(`^(\\| \`${ENTRY}\` \\|.*\\| \`)[0-9a-f]{7,40}(\` \\|)$`, "gm");
	if ((readme.match(pinRow) ?? []).length !== 1) fail(`expected one pinned-commit row for ${ENTRY} in README.md`);
	const listed = `${ENTRY}@${previous}`;
	if (!readme.includes(listed)) fail(`README.md never mentions ${listed} (the catalog picture's description)`);
	await Bun.write(readmeFile, readme.replace(pinRow, `$1${short}$2`).replaceAll(listed, `${ENTRY}@${version}`));

	run(["scripts/check-pins.sh"], market);
	if (!Bun.which("omp")) fail("omp is not on PATH; mort-market's scripts/screenshots.ts runs it");
	run(["bun", "scripts/screenshots.ts"], market);

	run(["git", "add", "-A"], market);
	console.log(run(["git", "diff", "--cached", "--stat"], market).out);
	console.log(run(["git", "diff", "--cached", "--", ".", ":!docs/images"], market).out);
	if (dryRun) {
		console.log("release-market: --dry-run, nothing committed or pushed");
		return;
	}

	run(["sh", "plugins/identity-scrub/githooks/install.sh"], market);
	run(["git", "commit", "-q", "-m", `Bump ${ENTRY} to ${version}`], market);
	// identity-scrub's pre-push exits 2 after rewriting a commit identity; the rewritten, unpushed commit then pushes.
	if (run(["git", "push", "-q", "origin", "HEAD:main"], market, [0, 2]).code === 2) {
		run(["git", "push", "-q", "origin", "HEAD:main"], market);
	}
	const pushed = run(["git", "rev-parse", "HEAD"], market).out.trim();
	console.log(`release-market: pushed https://github.com/mort-sh/mort-market/commit/${pushed}`);
}

const args = process.argv.slice(2);
// Resolved: identity-scrub's install.sh strips `git rev-parse --show-toplevel` (a real path) from its own `pwd`, so a
// clone under a symlinked temp directory (macOS /var -> /private/var) would get the wrong core.hooksPath.
const root = realpathSync(mkdtempSync(join(tmpdir(), "release-market-")));
try {
	const unknown = args.filter(a => a !== "--dry-run");
	if (unknown.length) fail(`unknown argument ${unknown.join(" ")} (usage: bun run release-market [--dry-run])`);
	await release(args.includes("--dry-run"), root);
} catch (error) {
	if (!(error instanceof Failure)) throw error;
	console.error(`release-market: ${error.message}`);
	process.exitCode = 1;
} finally {
	rmSync(root, { recursive: true, force: true });
}
