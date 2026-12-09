/**
 * Portkey routing: which gateway provider slug a request goes to, and which Portkey pricing
 * provider (`openai`, `google`, `bedrock`, …) prices that slug.
 */

export const PORTKEY_PROVIDER_HEADER = "x-portkey-provider";

/** Where one omp model is routed on the gateway. */
export interface PortkeyRoute {
	/** `@slug` from the model id or the `x-portkey-provider` header; a bare provider name when the header names one. */
	slug: string;
	/** Model id as the upstream provider knows it (without any `@slug/` prefix). */
	modelId: string;
}

/** What is known about a slug beyond its name. */
export interface SlugFacts {
	/** Result of `GET <gateway>/models` with the slug: the provider the gateway reported and whether it is self-hosted. */
	probed?: { provider?: string; selfHosted: boolean };
	/** `x-portkey-provider` response header seen on a real request through the slug. */
	observed?: string;
}

/** Case-insensitive header lookup. */
export function headerValue(headers: Record<string, string> | undefined, name: string): string | undefined {
	if (!headers) return undefined;
	const wanted = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === wanted && typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

/** True when any header is a Portkey control header (`x-portkey-*`). */
export function hasPortkeyHeaders(headers: Record<string, string> | undefined): boolean {
	return headers !== undefined && Object.keys(headers).some(key => key.toLowerCase().startsWith("x-portkey-"));
}

/** `@slug/model` id prefix routing wins over the `x-portkey-provider` header, as on the gateway. */
export function routeOf(modelId: string, headers: Record<string, string> | undefined): PortkeyRoute | undefined {
	const prefixed = /^(@[^/]+)\/(.+)$/.exec(modelId);
	if (prefixed) return { slug: prefixed[1]!, modelId: prefixed[2]! };
	const header = headerValue(headers, PORTKEY_PROVIDER_HEADER);
	return header ? { slug: header, modelId } : undefined;
}

/** `@team` and `team` name the same slug; config keys accept either. */
export function normalizeSlug(slug: string): string {
	const trimmed = slug.trim();
	return trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
}

// Longest names first so `azure-openai-…` is not read as `azure` and `vertex-ai-…` not as `vertex`.
const SLUG_PREFIXES: readonly [string, string][] = [
	["azure-openai", "azure-openai"],
	["vertex-ai", "vertex-ai"],
	["anthropic", "anthropic"],
	["bedrock", "bedrock"],
	["gemini", "google"],
	["google", "google"],
	["openai", "openai"],
	["vertex", "vertex-ai"],
	["azure", "azure-openai"],
];

/** Pricing provider implied by a slug's naming convention (`@openai-team` → `openai`), if any. */
export function slugPrefixProvider(slug: string): string | undefined {
	const name = slug.replace(/^@/, "").toLowerCase();
	for (const [prefix, provider] of SLUG_PREFIXES) {
		if (name === prefix || name.startsWith(`${prefix}-`) || name.startsWith(`${prefix}_`)) return provider;
	}
	return undefined;
}

/**
 * Pricing provider for a slug, or undefined when it must not be priced.
 *
 * Order: a bare provider name in the header; the config override; the gateway probe (a
 * self-hosted slug, whose model rows carry no `owned_by`, is never priced from a public list);
 * the slug's naming convention; finally a response header seen on a real request, except
 * `openai`, which self-hosted OpenAI-compatible slugs also report.
 */
export function resolvePricingProvider(
	slug: string,
	overrides: Readonly<Record<string, string>>,
	facts: SlugFacts,
): string | undefined {
	if (!slug.startsWith("@")) return slug.toLowerCase();
	const override = overrides[slug];
	if (override) return override;
	if (facts.probed) return facts.probed.selfHosted ? undefined : (facts.probed.provider ?? slugPrefixProvider(slug));
	const prefix = slugPrefixProvider(slug);
	if (prefix) return prefix;
	return facts.observed && facts.observed !== "openai" ? facts.observed : undefined;
}
