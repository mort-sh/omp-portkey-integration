import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { probeHeaders } from "../src/probe";
import { PricingStore, SlugStore } from "../src/store";

const DAY = 24 * 60 * 60 * 1000;
const PRICES = { "gpt-4o": { pricing_config: { pay_as_you_go: { request_token: { price: 0.00025 } } } } };

let dir: string;
let clock: number;
const now = () => clock;

interface Call {
	url: string;
	headers: Record<string, string>;
}

/** A fetch that records requests and answers from `respond`. */
function fakeFetch(respond: (call: Call) => Response | Promise<Response>): { fetch: typeof fetch; calls: Call[] } {
	const calls: Call[] = [];
	const impl = async (input: string | URL | Request, init?: RequestInit) => {
		const call = { url: String(input), headers: { ...(init?.headers as Record<string, string>) } };
		calls.push(call);
		return respond(call);
	};
	return { fetch: impl as typeof fetch, calls };
}

const offline = () => fakeFetch(() => Promise.reject(new Error("offline")));

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "portkey-store-"));
	clock = 1_000_000;
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("PricingStore", () => {
	test("downloads a missing file, caches it with its etag, and serves it offline afterwards", async () => {
		const online = fakeFetch(() => Response.json(PRICES, { headers: { etag: '"v1"' } }));
		const store = new PricingStore({ dir, fetch: online.fetch, now });
		expect(await store.get("openai", 1000)).toEqual(PRICES);
		expect(online.calls[0]?.url).toBe("https://configs.portkey.ai/pricing/openai.json");

		const cold = offline();
		const restarted = new PricingStore({ dir, fetch: cold.fetch, now });
		expect(restarted.peek("openai")).toEqual(PRICES);
		expect(await restarted.get("openai", 1000)).toEqual(PRICES);
		expect(cold.calls).toHaveLength(0);
	});

	test("a stale file is served at once and renewed by a conditional request answered 304", async () => {
		const seed = fakeFetch(() => Response.json(PRICES, { headers: { etag: '"v1"' } }));
		await new PricingStore({ dir, fetch: seed.fetch, now }).get("openai", 1000);

		clock += DAY + 1;
		const revalidate = fakeFetch(() => new Response(null, { status: 304 }));
		const store = new PricingStore({ dir, fetch: revalidate.fetch, now });
		expect(await store.get("openai", 0)).toEqual(PRICES);
		await store.refresh("openai");
		expect(revalidate.calls).toHaveLength(1);
		expect(revalidate.calls[0]?.headers["If-None-Match"]).toBe('"v1"');

		// Renewed: a fresh instance within the TTL makes no request.
		const after = fakeFetch(() => Response.json({}));
		expect(await new PricingStore({ dir, fetch: after.fetch, now }).get("openai", 1000)).toEqual(PRICES);
		expect(after.calls).toHaveLength(0);
	});

	test("a stale file survives a failed refresh", async () => {
		const seed = fakeFetch(() => Response.json(PRICES));
		await new PricingStore({ dir, fetch: seed.fetch, now }).get("openai", 1000);
		clock += DAY + 1;
		const errors: string[] = [];
		const store = new PricingStore({ dir, fetch: offline().fetch, now, onError: message => errors.push(message) });
		await store.refresh("openai");
		expect(store.peek("openai")).toEqual(PRICES);
		expect(errors).toEqual(["pricing/openai: offline"]);
	});

	test("offline with no cache: nothing is priced and the failure is not retried within the retry window", async () => {
		const cold = offline();
		const store = new PricingStore({ dir, fetch: cold.fetch, now, retryMs: 60_000 });
		expect(await store.get("openai", 1000)).toBeUndefined();
		expect(await store.get("openai", 1000)).toBeUndefined();
		expect(cold.calls).toHaveLength(1);
		clock += 60_001;
		await store.get("openai", 1000);
		expect(cold.calls).toHaveLength(2);
	});

	test("a slow download does not hold the caller past its wait", async () => {
		const { promise: never } = Promise.withResolvers<Response>();
		const store = new PricingStore({ dir, fetch: fakeFetch(() => never).fetch, now });
		const started = performance.now();
		expect(await store.get("openai", 20)).toBeUndefined();
		expect(performance.now() - started).toBeLessThan(500);
	});

	test("provider names that are not Portkey ids never reach the network or the file system", async () => {
		const online = fakeFetch(() => Response.json(PRICES));
		const store = new PricingStore({ dir, fetch: online.fetch, now });
		expect(await store.get("../escape", 1000)).toBeUndefined();
		expect(online.calls).toHaveLength(0);
	});
});

describe("SlugStore", () => {
	const gateway = "https://gateway.example.com/v1/";

	test("a slug whose model rows carry no owned_by is self-hosted; the probe is cached on disk", async () => {
		const probe = fakeFetch(
			() =>
				new Response(JSON.stringify({ data: [{ id: "team/model-a" }, { id: "team/model-b" }] }), {
					headers: { "x-portkey-provider": "openai" },
				}),
		);
		await new SlugStore({ dir, fetch: probe.fetch, now }).probe({ baseUrl: gateway, slug: "@team" }, 1000);
		expect(probe.calls[0]?.url).toBe("https://gateway.example.com/v1/models");
		expect(probe.calls[0]?.headers["x-portkey-provider"]).toBe("@team");

		const restarted = new SlugStore({ dir, fetch: offline().fetch, now });
		expect(restarted.facts(gateway, "@team")).toEqual({
			probed: { provider: "openai", selfHosted: true },
			observed: undefined,
		});
	});

	test("a catalog slug reports its provider type; observed headers are kept per slug", async () => {
		const probe = fakeFetch(
			() =>
				new Response(JSON.stringify({ data: [{ id: "gemini-x", owned_by: "google" }] }), {
					headers: { "x-portkey-provider": "google" },
				}),
		);
		const store = new SlugStore({ dir, fetch: probe.fetch, now });
		await store.probe({ baseUrl: gateway, slug: "@gemini-team" }, 1000);
		store.observe(gateway, "@other", "Bedrock");
		expect(store.facts(gateway, "@gemini-team").probed).toEqual({ provider: "google", selfHosted: false });
		expect(store.facts(gateway, "@other")).toEqual({ probed: undefined, observed: "bedrock" });
	});

	test("a rejected probe records nothing", async () => {
		const denied = fakeFetch(() => Response.json({ message: "Invalid API Key" }, { status: 401 }));
		const store = new SlugStore({ dir, fetch: denied.fetch, now });
		await store.probe({ baseUrl: gateway, slug: "@team" }, 1000);
		expect(store.facts(gateway, "@team").probed).toBeUndefined();
	});
});

describe("probeHeaders", () => {
	test("scopes to the slug and adds a bearer key only when no Portkey key header is configured", () => {
		expect(
			probeHeaders({ baseUrl: "", slug: "@team", headers: { "X-Portkey-Provider": "@old" }, apiKey: "k" }),
		).toEqual({
			"x-portkey-provider": "@team",
			Authorization: "Bearer k",
		});
		expect(probeHeaders({ baseUrl: "", slug: "@team", headers: { "x-portkey-api-key": "p" }, apiKey: "k" })).toEqual({
			"x-portkey-api-key": "p",
			"x-portkey-provider": "@team",
		});
	});
});
