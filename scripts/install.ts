#!/usr/bin/env bun
/**
 * Installs this extension into omp's user-level config so it's auto-discovered
 * by every omp session (not just ones started with `-e <path>`).
 *
 * omp's live user settings store is YAML at `~/.omp/agent/config.yml` (a legacy
 * `settings.json` in the same directory is migrated into it once, at startup,
 * and not read again afterward — writing there is a no-op on an already-
 * migrated install). This script edits `config.yml` directly, adding this
 * repo's absolute directory path to the top-level `extensions:` array — omp
 * resolves a directory entry via its `package.json`'s `omp.extensions` field.
 * Idempotent: safe to run repeatedly; every other key is preserved untouched.
 */
import * as os from "node:os";
import * as path from "node:path";
import { parseDocument } from "yaml";

const repoDir = path.resolve(import.meta.dir, "..");
const configPath = path.join(os.homedir(), ".omp", "agent", "config.yml");

const file = Bun.file(configPath);
const raw = (await file.exists()) ? await file.text() : "";
const doc = parseDocument(raw, { keepSourceTokens: true });

const existing = (doc.get("extensions") as { toJSON(): unknown[] } | undefined)?.toJSON() ?? [];
if (existing.includes(repoDir)) {
	console.log(`Already installed: ${configPath} already lists ${repoDir}`);
} else {
	doc.set("extensions", [...existing, repoDir]);
	await Bun.write(configPath, doc.toString());
	console.log(`Installed portkey-integration into ${configPath}`);
}
