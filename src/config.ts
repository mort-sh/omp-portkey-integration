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
 */
import * as fs from "node:fs";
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
