/**
 * Optional settings file, `~/.omp/agent/portkey-integration.json`:
 *
 * ```json
 * {
 *   "includeProviders": ["my-gateway"],
 *   "excludeProviders": ["portkey-scratch"],
 *   "slugProviders": { "@self-hosted-team": "openai" }
 * }
 * ```
 *
 * - `includeProviders`: omp providers to price even when they carry no Portkey header or `@slug/` id.
 * - `excludeProviders`: omp providers never to touch.
 * - `slugProviders`: gateway slug → Portkey pricing provider (`openai`, `anthropic`, `google`,
 *   `vertex-ai`, `bedrock`, …). Wins over the gateway probe, and is the only way to price a
 *   self-hosted slug.
 *
 * `/portkey` (`command.ts`) edits the file in a settings panel and applies each change to the running session.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeSlug } from "./slugs";
import { isRecord } from "./type-guards";

export interface PortkeySettings {
	includeProviders: readonly string[];
	excludeProviders: readonly string[];
	/** Keys are `@slug`; values are lowercase Portkey provider ids. */
	slugProviders: Readonly<Record<string, string>>;
}

export interface LoadedSettings {
	settings: PortkeySettings;
	/** Human-readable problems with the file; the offending fields are ignored. */
	problems: string[];
}

export const EMPTY_SETTINGS: PortkeySettings = { includeProviders: [], excludeProviders: [], slugProviders: {} };

export type SettingKey = keyof PortkeySettings;

/** The settings in the order `/portkey` shows them. */
export const SETTING_KEYS: readonly SettingKey[] = ["includeProviders", "excludeProviders", "slugProviders"];

/** Validate a parsed settings object; unknown or malformed fields are reported and ignored. */
export function parseSettings(raw: unknown): LoadedSettings {
	if (raw === undefined) return { settings: EMPTY_SETTINGS, problems: [] };
	if (!isRecord(raw)) return { settings: EMPTY_SETTINGS, problems: ["settings must be a JSON object"] };
	const problems: string[] = [];
	const stringList = (field: "includeProviders" | "excludeProviders"): string[] => {
		const value = raw[field];
		if (value === undefined) return [];
		if (Array.isArray(value) && value.every(item => typeof item === "string")) return value;
		problems.push(`${field} must be an array of provider names`);
		return [];
	};
	const slugProviders: Record<string, string> = {};
	if (isRecord(raw.slugProviders)) {
		for (const [slug, provider] of Object.entries(raw.slugProviders)) {
			if (typeof provider === "string" && provider.trim()) {
				slugProviders[normalizeSlug(slug)] = provider.trim().toLowerCase();
			} else {
				problems.push(`slugProviders["${slug}"] must be a Portkey provider name`);
			}
		}
	} else if (raw.slugProviders !== undefined) {
		problems.push("slugProviders must be an object of slug → Portkey provider");
	}
	for (const key of Object.keys(raw)) {
		if (key !== "includeProviders" && key !== "excludeProviders" && key !== "slugProviders") {
			problems.push(`unknown setting "${key}"`);
		}
	}
	return {
		settings: {
			includeProviders: stringList("includeProviders"),
			excludeProviders: stringList("excludeProviders"),
			slugProviders,
		},
		problems,
	};
}

/** Read and validate the settings file; a missing file means defaults. */
export function loadSettings(file: string): LoadedSettings {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch {
		return { settings: EMPTY_SETTINGS, problems: [] };
	}
	try {
		return parseSettings(JSON.parse(text));
	} catch (error) {
		return {
			settings: EMPTY_SETTINGS,
			problems: [`${file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`],
		};
	}
}

/** A provider list as a setting holds it: names trimmed, none empty, none twice. Throws on anything else. */
export function parseProviderList(key: "includeProviders" | "excludeProviders", items: readonly string[]): string[] {
	const names = items.map(item => item.trim());
	if (names.some(name => name === "")) throw new Error(`${key} cannot hold an empty provider name`);
	const twice = names.find((name, i) => names.indexOf(name) !== i);
	if (twice !== undefined) throw new Error(`${twice} is in ${key} twice`);
	return names;
}

/** One `slugProviders` entry as a line: `@slug=provider`. */
export const slugItem = (slug: string, provider: string): string => `${slug}=${provider}`;

/**
 * `slugProviders` from `@slug=provider` lines, by the rules the settings file is read with: the slug gains its `@`, the
 * provider is lowercased. Throws on a line that is not `slug=provider` or names a slug twice.
 */
export function parseSlugItems(items: readonly string[]): Record<string, string> {
	const raw: Record<string, string> = {};
	for (const item of items) {
		const at = item.indexOf("=");
		const slug = at < 0 ? "" : item.slice(0, at).trim();
		const provider = at < 0 ? "" : item.slice(at + 1).trim();
		if (slug.replace(/^@/, "") === "" || provider === "") {
			throw new Error(`"${item}" is not @slug=provider, such as @self-hosted-team=openai`);
		}
		if (/[\s/]/.test(slug) || /\s/.test(provider)) {
			throw new Error(`"${item}" is not @slug=provider: a slug holds no spaces or /, a provider no spaces`);
		}
		const key = normalizeSlug(slug);
		if (key in raw) throw new Error(`${key} is in slugProviders twice`);
		raw[key] = provider;
	}
	const { settings, problems } = parseSettings({ slugProviders: raw });
	if (problems[0] !== undefined) throw new Error(problems[0]);
	return { ...settings.slugProviders };
}

/**
 * Save one setting in the settings file and return the file's settings as omp loads them. Only `key` changes: every
 * other key, unknown ones included, stays as written, and an empty value removes the key. A file that is not a JSON
 * object is left alone (an Error says so). The file is written to a temporary file and renamed over it, so a failed
 * write never leaves it half written; a symlinked file is written through to its target.
 */
export function saveSetting(
	file: string,
	key: SettingKey,
	value: readonly string[] | Readonly<Record<string, string>>,
): LoadedSettings {
	let text: string | undefined;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	let raw: unknown = {};
	if (text !== undefined) {
		try {
			raw = JSON.parse(text);
		} catch {
			throw new Error(`${file} is not valid JSON; fix or remove it first`);
		}
	}
	if (!isRecord(raw)) throw new Error(`${file} does not hold a JSON object; fix or remove it first`);
	const next: Record<string, unknown> = { ...raw };
	const empty = Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0;
	if (empty) delete next[key];
	else next[key] = Array.isArray(value) ? [...value] : { ...value };

	let target = file;
	try {
		target = fs.realpathSync(file);
	} catch {
		// No file yet: it is written where it is named.
	}
	fs.mkdirSync(path.dirname(target), { recursive: true });
	const temp = `${target}.${process.pid}.tmp`;
	try {
		fs.writeFileSync(temp, `${JSON.stringify(next, null, "\t")}\n`);
		fs.renameSync(temp, target);
	} catch (error) {
		fs.rmSync(temp, { force: true });
		throw error;
	}
	return parseSettings(next);
}
