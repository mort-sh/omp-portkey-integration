import { describe, expect, test } from "bun:test";
import {
	candidateIds,
	centsPerTokenToUsdPerMillion,
	type PortkeyPricingFile,
	resolvePortkeyCost,
} from "../src/pricing";

// Trimmed excerpts of https://configs.portkey.ai/pricing/<provider>.json.
const openai = (await Bun.file(new URL("fixtures/openai.json", import.meta.url)).json()) as PortkeyPricingFile;
const google = (await Bun.file(new URL("fixtures/google.json", import.meta.url)).json()) as PortkeyPricingFile;
const bedrock = (await Bun.file(new URL("fixtures/bedrock.json", import.meta.url)).json()) as PortkeyPricingFile;
const anthropic = (await Bun.file(new URL("fixtures/anthropic.json", import.meta.url)).json()) as PortkeyPricingFile;

describe("centsPerTokenToUsdPerMillion", () => {
	test("converts Portkey cents per token to USD per million tokens without float noise", () => {
		expect(centsPerTokenToUsdPerMillion(0.00025)).toBe(2.5);
		expect(centsPerTokenToUsdPerMillion(0.000002)).toBe(0.02);
		expect(centsPerTokenToUsdPerMillion(0.000375)).toBe(3.75);
	});
});

describe("resolvePortkeyCost", () => {
	test("exact key", () => {
		expect(resolvePortkeyCost(openai, "gpt-4o")).toEqual({
			key: "gpt-4o",
			cost: { input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 0 },
		});
	});

	test("a model without cache_write_input_token prices cache writes at zero", () => {
		const resolved = resolvePortkeyCost(openai, "gpt-5.4-nano");
		expect(resolved?.cost).toMatchObject({ input: 0.2, output: 1.25, cacheRead: 0.02, cacheWrite: 0 });
	});

	test("custom_pricing context_tier_map becomes longContext above the upper tier's threshold", () => {
		expect(resolvePortkeyCost(openai, "gpt-6.2-sol")?.cost).toEqual({
			input: 2,
			output: 10,
			cacheRead: 0.1,
			cacheWrite: 2.5,
			longContext: { input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5, inputThreshold: 272_000 },
		});
	});

	test("a service tier selects its execution mode; a missing mode falls back to standard", () => {
		expect(resolvePortkeyCost(openai, "gpt-6.2-sol", { serviceTier: "priority" })?.cost).toMatchObject({
			input: 4,
			output: 20,
			longContext: { input: 8, output: 30, inputThreshold: 272_000 },
		});
		expect(resolvePortkeyCost(openai, "gpt-6.2-sol", { serviceTier: "ultrafast" })?.cost.input).toBe(4);
		// gpt-6.2-sol has no flex mode in the data.
		expect(resolvePortkeyCost(openai, "gpt-6.2-sol", { serviceTier: "flex" })?.cost.input).toBe(2);
	});

	test("date-stripped ids, both date styles", () => {
		expect(resolvePortkeyCost(openai, "gpt-5.4-nano-2099-01-01")?.key).toBe("gpt-5.4-nano");
		expect(resolvePortkeyCost(anthropic, "claude-opus-4-1-20990101")?.cost).toEqual({
			input: 15,
			output: 75,
			cacheRead: 1.5,
			cacheWrite: 18.75,
		});
	});

	test("-lte-<N>k / -gt-<N>k sibling keys become a base card plus longContext", () => {
		expect(resolvePortkeyCost(google, "deep-research-pro-preview-12-2025")).toEqual({
			key: "deep-research-pro-preview-12-2025-lte-128k",
			cost: {
				input: 2,
				output: 12,
				cacheRead: 0.2,
				cacheWrite: 0,
				longContext: { input: 4, output: 18, cacheRead: 0.4, cacheWrite: 0, inputThreshold: 128_000 },
			},
		});
	});

	test("bedrock cross-region prefixes fall back to the regionless key; versioned ids match exactly", () => {
		expect(resolvePortkeyCost(bedrock, "eu.anthropic.claude-sonnet-5-5")?.key).toBe("anthropic.claude-sonnet-5-5");
		expect(resolvePortkeyCost(bedrock, "global.anthropic.claude-sonnet-5-5")?.cost).toEqual({
			input: 2,
			output: 10,
			cacheRead: 0.1,
			cacheWrite: 2.5,
		});
		expect(resolvePortkeyCost(bedrock, "anthropic.claude-3-5-haiku-20241022-v1:0")?.cost.input).toBe(0.8);
	});

	test("entries merge over the provider's default card", () => {
		const file: PortkeyPricingFile = {
			default: { pricing_config: { pay_as_you_go: { cache_write_input_token: { price: 0.0001 } } } },
			"team-model": {
				pricing_config: { pay_as_you_go: { request_token: { price: 0.0001 }, response_token: { price: 0.0004 } } },
			},
		};
		expect(resolvePortkeyCost(file, "team-model")?.cost).toEqual({
			input: 1,
			output: 4,
			cacheRead: 0,
			cacheWrite: 1,
		});
	});

	test("unknown models, the default entry itself and zero-priced entries are unpriced", () => {
		expect(resolvePortkeyCost(openai, "no-such-model")).toBeUndefined();
		expect(resolvePortkeyCost(openai, "default")).toBeUndefined();
		const zero: PortkeyPricingFile = {
			free: { pricing_config: { pay_as_you_go: { request_token: { price: 0 }, response_token: { price: 0 } } } },
		};
		expect(resolvePortkeyCost(zero, "free")).toBeUndefined();
	});
});

describe("candidateIds", () => {
	test("orders exact, date-stripped, then regionless variants without duplicates", () => {
		expect(candidateIds("us.anthropic.claude-x-20990101")).toEqual([
			"us.anthropic.claude-x-20990101",
			"us.anthropic.claude-x",
			"anthropic.claude-x-20990101",
			"anthropic.claude-x",
		]);
		expect(candidateIds("gpt-4o")).toEqual(["gpt-4o"]);
	});
});
