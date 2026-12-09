import { describe, expect, test } from "bun:test";
import { resolvePricingProvider, routeOf, slugPrefixProvider } from "../src/slugs";

describe("routeOf", () => {
	test("an @slug/ id prefix wins over the routing header", () => {
		expect(routeOf("@openai-team/gpt-4o", { "x-portkey-provider": "@other" })).toEqual({
			slug: "@openai-team",
			modelId: "gpt-4o",
		});
	});

	test("the routing header is read case-insensitively", () => {
		expect(routeOf("gpt-4o", { "X-Portkey-Provider": " @openai-team " })).toEqual({
			slug: "@openai-team",
			modelId: "gpt-4o",
		});
	});

	test("models without either are not routed", () => {
		expect(routeOf("gpt-4o", { "x-portkey-api-key": "k" })).toBeUndefined();
	});
});

describe("slugPrefixProvider", () => {
	test("maps naming conventions, longest prefix first", () => {
		expect(slugPrefixProvider("@openai-team")).toBe("openai");
		expect(slugPrefixProvider("@azure-openai-team")).toBe("azure-openai");
		expect(slugPrefixProvider("@vertex-ai-team")).toBe("vertex-ai");
		expect(slugPrefixProvider("@vertex-team")).toBe("vertex-ai");
		expect(slugPrefixProvider("@gemini_team")).toBe("google");
		expect(slugPrefixProvider("@bedrock")).toBe("bedrock");
	});

	test("does not guess from partial words or unknown names", () => {
		expect(slugPrefixProvider("@openaiteam")).toBeUndefined();
		expect(slugPrefixProvider("@team")).toBeUndefined();
	});
});

describe("resolvePricingProvider", () => {
	test("a bare provider name in the header is the pricing provider", () => {
		expect(resolvePricingProvider("Anthropic", {}, {})).toBe("anthropic");
	});

	test("config overrides win, even over a self-hosted probe", () => {
		const facts = { probed: { provider: "openai", selfHosted: true } };
		expect(resolvePricingProvider("@team", { "@team": "openai" }, facts)).toBe("openai");
	});

	test("a self-hosted slug is never priced from the public list", () => {
		expect(resolvePricingProvider("@openai-team", {}, { probed: { provider: "openai", selfHosted: true } })).toBe(
			undefined,
		);
	});

	test("the probe's provider wins over the naming convention", () => {
		expect(
			resolvePricingProvider("@openai-team", {}, { probed: { provider: "azure-openai", selfHosted: false } }),
		).toBe("azure-openai");
		expect(resolvePricingProvider("@gemini-team", {}, { probed: { selfHosted: false } })).toBe("google");
	});

	test("without a probe: naming convention, then an observed header other than openai", () => {
		expect(resolvePricingProvider("@bedrock-team", {}, { observed: "openai" })).toBe("bedrock");
		expect(resolvePricingProvider("@team", {}, { observed: "anthropic" })).toBe("anthropic");
		// Self-hosted OpenAI-compatible slugs also report openai, so it proves nothing on its own.
		expect(resolvePricingProvider("@team", {}, { observed: "openai" })).toBeUndefined();
	});
});
