/**
 * Portkey pricing data → omp rate cards.
 *
 * Source: https://configs.portkey.ai/pricing/<provider>.json (the public Portkey-AI/models
 * database). Prices there are US cents per token; omp's `ModelCost` is USD per million
 * tokens, so every price is multiplied by 10,000.
 *
 * The files are large and only a handful of fields matter, so entries stay `unknown` and are
 * read field by field where they are used.
 */
import type { ModelCost, ServiceTier, TokenCost } from "@oh-my-pi/pi-ai";
import { isRecord } from "./type-guards";

/** A Portkey pricing file: model id → entry, plus a `default` entry merged under every model. */
export type PortkeyPricingFile = Record<string, unknown>;

type RateCard = Record<string, unknown>;

interface Tier {
	threshold: number;
	card: RateCard;
}

export interface ResolvedPortkeyCost {
	/** Key of the pricing-file entry the cost came from. */
	key: string;
	cost: ModelCost;
}

const CENTS_PER_TOKEN_TO_USD_PER_MILLION = 10_000;

/** US cents per token → US dollars per million tokens, rounded off float noise. */
export function centsPerTokenToUsdPerMillion(cents: number): number {
	return Number((cents * CENTS_PER_TOKEN_TO_USD_PER_MILLION).toPrecision(12));
}

/** Portkey execution mode that prices a request sent with `serviceTier`; undefined means standard. */
export function executionModeFor(serviceTier: ServiceTier | undefined): string | undefined {
	switch (serviceTier) {
		case "priority":
			return "priority";
		case "flex":
			return "flex";
		case "ultrafast":
			return "fast";
		default:
			return undefined;
	}
}

/**
 * Ids to try for `modelId`, in order: exact, date-stripped, then the same without a
 * Bedrock cross-region inference prefix (`us.`, `eu.`, `global.`, …).
 */
export function candidateIds(modelId: string): string[] {
	const ids: string[] = [];
	const add = (id: string) => {
		if (id && !ids.includes(id)) ids.push(id);
	};
	const regionless = modelId.replace(/^(?:us-gov|us|eu|apac|ap|au|ca|jp|in|global)\.(?=[a-z])/, "");
	for (const id of [modelId, regionless]) {
		add(id);
		add(id.replace(/-\d{4}-\d{2}-\d{2}$/, ""));
		add(id.replace(/-\d{8}$/, ""));
	}
	return ids;
}

/**
 * Resolve the omp rate card for `modelId` from a Portkey pricing file.
 *
 * Lookup per candidate id: the exact key (using `custom_pricing` context tiers when present),
 * then `<id>-lte-<N>k` / `<id>-gt-<N>k` sibling keys. Two context tiers map onto omp's
 * `longContext` (the upper tier's threshold is exclusive, as Portkey's `gt-` names say).
 * Returns undefined when no entry matches or the match prices both input and output at zero.
 */
export function resolvePortkeyCost(
	file: PortkeyPricingFile,
	modelId: string,
	options: { serviceTier?: ServiceTier } = {},
): ResolvedPortkeyCost | undefined {
	const mode = executionModeFor(options.serviceTier);
	const defaultEntry = file.default;
	const defaultCard = (isRecord(defaultEntry) ? payAsYouGo(defaultEntry.pricing_config) : undefined) ?? {};
	for (const id of candidateIds(modelId)) {
		const entry = id === "default" ? undefined : file[id];
		if (isRecord(entry)) {
			const cost = costFromTiers(entryTiers(entry, mode), defaultCard);
			if (cost) return { key: id, cost };
		}
		const suffixed = suffixTiers(file, id, mode);
		if (suffixed) {
			const cost = costFromTiers(suffixed.tiers, defaultCard);
			if (cost) return { key: suffixed.key, cost };
		}
	}
	return undefined;
}

/** Tiers of one entry: `custom_pricing` default-region execution mode when present, else `pricing_config`. */
function entryTiers(entry: Record<string, unknown>, mode: string | undefined): Tier[] {
	const custom = isRecord(entry.custom_pricing) ? entry.custom_pricing : undefined;
	const regions = isRecord(custom?.regions) ? custom.regions : undefined;
	const region = isRecord(regions?.default) ? regions.default : undefined;
	const modes = isRecord(region?.execution_modes) ? region.execution_modes : undefined;
	const execution = modes ? ((mode ? modes[mode] : undefined) ?? modes.standard) : undefined;
	if (isRecord(execution)) {
		const tiers: Tier[] = [];
		const contextTiers = execution.context_tiers;
		if (isRecord(contextTiers)) {
			for (const [threshold, name] of tierNames(custom?.context_tier_map, contextTiers)) {
				const tier = contextTiers[name];
				const card = isRecord(tier) ? payAsYouGo(tier.pricing_config) : undefined;
				if (card) tiers.push({ threshold, card });
			}
		} else {
			const card = payAsYouGo(execution.pricing_config);
			if (card) tiers.push({ threshold: 0, card });
		}
		if (tiers.length > 0) return tiers;
	}
	const card = payAsYouGo(entry.pricing_config);
	return card ? [{ threshold: 0, card }] : [];
}

/** `[threshold, tierName]` pairs from `context_tier_map`, else parsed from `lte-<N>k` / `gt-<N>k` names. */
function tierNames(map: unknown, tiers: Record<string, unknown>): [number, string][] {
	if (isRecord(map)) {
		return Object.entries(map).flatMap(([threshold, name]) => {
			const value = Number(threshold);
			return Number.isFinite(value) && typeof name === "string" ? [[value, name] as [number, string]] : [];
		});
	}
	return Object.keys(tiers).flatMap(name => {
		const threshold = tierThreshold(name);
		return threshold === undefined ? [] : [[threshold, name] as [number, string]];
	});
}

function tierThreshold(name: string): number | undefined {
	if (/^lte-\d+k$/.test(name)) return 0;
	const gt = /^gt-(\d+)k$/.exec(name);
	return gt ? Number(gt[1]) * 1000 : undefined;
}

/** Google-style tiering: separate `<id>-lte-128k` and `<id>-gt-128k` entries instead of `<id>`. */
function suffixTiers(
	file: PortkeyPricingFile,
	id: string,
	mode: string | undefined,
): { key: string; tiers: Tier[] } | undefined {
	const prefix = `${id}-`;
	const tiers: Tier[] = [];
	let key: string | undefined;
	for (const [name, entry] of Object.entries(file)) {
		if (!name.startsWith(prefix) || !isRecord(entry)) continue;
		const threshold = tierThreshold(name.slice(prefix.length));
		if (threshold === undefined) continue;
		const card = entryTiers(entry, mode)[0]?.card;
		if (!card) continue;
		tiers.push({ threshold, card });
		if (threshold === 0) key = name;
	}
	return key === undefined ? undefined : { key, tiers };
}

function costFromTiers(tiers: Tier[], defaultCard: RateCard): ModelCost | undefined {
	const sorted = [...tiers].sort((a, b) => a.threshold - b.threshold);
	const base = sorted[0];
	if (!base) return undefined;
	const baseCost = tokenCost({ ...defaultCard, ...base.card });
	if (!baseCost) return undefined;
	// omp models one long-context tier; the first tier above the base is the one that matters.
	const upper = sorted.find(tier => tier.threshold > base.threshold);
	const upperCost = upper ? tokenCost({ ...defaultCard, ...upper.card }) : undefined;
	if (!upper || !upperCost) return baseCost;
	return { ...baseCost, longContext: { ...upperCost, inputThreshold: upper.threshold } };
}

function tokenCost(card: RateCard): TokenCost | undefined {
	const input = unitPrice(card, "request_token");
	const output = unitPrice(card, "response_token");
	if (input === 0 && output === 0) return undefined;
	return {
		input: centsPerTokenToUsdPerMillion(input),
		output: centsPerTokenToUsdPerMillion(output),
		cacheRead: centsPerTokenToUsdPerMillion(unitPrice(card, "cache_read_input_token")),
		cacheWrite: centsPerTokenToUsdPerMillion(unitPrice(card, "cache_write_input_token")),
	};
}

function unitPrice(card: RateCard, unit: string): number {
	const value = card[unit];
	const price = isRecord(value) ? value.price : undefined;
	return typeof price === "number" && Number.isFinite(price) && price > 0 ? price : 0;
}

function payAsYouGo(config: unknown): RateCard | undefined {
	if (!isRecord(config)) return undefined;
	const card = config.pay_as_you_go;
	return isRecord(card) ? card : undefined;
}
