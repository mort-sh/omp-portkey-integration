import { describe, expect, test } from "bun:test";
import { EMPTY_SETTINGS, parseSettings } from "../src/config";
import { type DetectableModel, decideProvider } from "../src/detect";

const headerRouted: DetectableModel = {
	provider: "gw",
	id: "gpt-4o",
	api: "openai-responses",
	headers: { "x-portkey-provider": "@openai-team" },
};

describe("decideProvider", () => {
	test("hooks providers routed by header or by @slug/ id", () => {
		expect(decideProvider("gw", [headerRouted], EMPTY_SETTINGS).hook).toBe(true);
		const prefixed = { provider: "gw", id: "@openai-team/gpt-4o", api: "openai-completions" };
		expect(decideProvider("gw", [prefixed], EMPTY_SETTINGS).hook).toBe(true);
	});

	test("ignores ordinary providers unless included; exclusion always wins", () => {
		const plain = { provider: "gw", id: "gpt-4o", api: "openai-responses" };
		expect(decideProvider("gw", [plain], EMPTY_SETTINGS)).toEqual({ provider: "gw", hook: false });
		const include = { ...EMPTY_SETTINGS, includeProviders: ["gw"] };
		expect(decideProvider("gw", [plain], include).hook).toBe(true);
		const both = { ...include, excludeProviders: ["gw"] };
		expect(decideProvider("gw", [headerRouted], both).hook).toBe(false);
	});

	test("refuses providers whose chat models use an api it cannot hand back; non-chat models do not count", () => {
		const google = { ...headerRouted, api: "google-generative-ai" };
		expect(decideProvider("gw", [headerRouted, google], EMPTY_SETTINGS)).toEqual({
			provider: "gw",
			hook: false,
			reason: "unsupported api google-generative-ai",
		});
		const embedding = { ...headerRouted, api: "openai-embeddings", kind: "embedding" };
		expect(decideProvider("gw", [headerRouted, embedding], EMPTY_SETTINGS).hook).toBe(true);
	});

	test("an included provider with no models yet is pending, not refused", () => {
		const include = { ...EMPTY_SETTINGS, includeProviders: ["gw"] };
		expect(decideProvider("gw", [], include)).toEqual({ provider: "gw", hook: false, pending: true });
	});
});

describe("parseSettings", () => {
	test("normalises slug keys and provider names and reports malformed fields", () => {
		const { settings, problems } = parseSettings({
			excludeProviders: ["scratch"],
			slugProviders: { "self-hosted": " OpenAI ", "@broken": 3 },
			includeProviders: "gw",
			extra: true,
		});
		expect(settings).toEqual({
			includeProviders: [],
			excludeProviders: ["scratch"],
			slugProviders: { "@self-hosted": "openai" },
		});
		expect(problems).toEqual([
			'slugProviders["@broken"] must be a Portkey provider name',
			'unknown setting "extra"',
			"includeProviders must be an array of provider names",
		]);
	});
});
