import { describe, expect, test } from "bun:test";
import type { ModelCost } from "@oh-my-pi/pi-ai";
import { CatalogPricer, type PricedRow } from "../src/catalog";
import { hookRegistry, type RegistryListener } from "../src/registry-hook";

interface Row extends PricedRow {
	id: string;
}

const FREE: ModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const PORTKEY: ModelCost = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const CATALOG: ModelCost = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };

/** A registry stand-in that, like omp's, builds new row objects on every catalog rebuild. */
function registryClass() {
	return class FakeRegistry {
		rows: Row[] = [];
		refreshes = 0;

		rebuild(): void {
			// Rows share one cost object, as bundled catalog rows can.
			this.rows = [
				{ provider: "portkey", id: "gpt-6.2-sol", cost: FREE },
				{ provider: "portkey", id: "unlisted", cost: FREE },
				{ provider: "portkey", id: "claude", cost: CATALOG },
				{ provider: "openai", id: "gpt-6.2-sol", cost: FREE },
			];
		}

		getAll(): Row[] {
			return this.rows;
		}

		getAvailable(): Row[] {
			return this.rows.filter(row => row.provider !== "offline");
		}

		getAvailableForProviders(): Row[] {
			return this.rows;
		}

		getProviderModels(provider: string): Row[] {
			return this.rows.filter(row => row.provider === provider);
		}

		find(provider: string, id: string): Row | undefined {
			return this.rows.find(row => row.provider === provider && row.id === id);
		}

		async refreshRuntimeProviders(): Promise<void> {
			this.refreshes++;
		}
	};
}

function pricer(prices: Record<string, ModelCost> = { "gpt-6.2-sol": PORTKEY, claude: PORTKEY }) {
	return new CatalogPricer<Row>({
		priced: provider => provider === "portkey",
		costOf: row => prices[row.id],
	});
}

function listener(catalog: CatalogPricer<Row>, overrides: Partial<RegistryListener<unknown>> = {}) {
	return {
		read: (result: unknown) => catalog.apply(result),
		refreshed: async () => {},
		onError: () => {},
		...overrides,
	};
}

const costs = (rows: Row[]) => Object.fromEntries(rows.map(row => [`${row.provider}/${row.id}`, row.cost]));

describe("catalog pricing through the registry hook", () => {
	test("prices every rebuild's rows on first read, in place, only where Portkey has a price", () => {
		const Registry = registryClass();
		const registry = new Registry();
		hookRegistry(Registry.prototype, listener(pricer()));

		for (let rebuild = 0; rebuild < 2; rebuild++) {
			registry.rebuild();
			const first = registry.getAvailable()[0];
			expect(costs(registry.getAll())).toEqual({
				"portkey/gpt-6.2-sol": PORTKEY,
				"portkey/unlisted": FREE,
				"portkey/claude": PORTKEY,
				"openai/gpt-6.2-sol": FREE,
			});
			// Readers keep the registry's row objects.
			expect(registry.find("portkey", "gpt-6.2-sol")).toBe(first);
		}
		expect(FREE).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	});

	test("a provider's rows are priced once it is decided, on the next read", () => {
		const Registry = registryClass();
		const registry = new Registry();
		const decided = new Set<string>();
		const catalog = new CatalogPricer<Row>({ priced: provider => decided.has(provider), costOf: () => PORTKEY });
		hookRegistry(Registry.prototype, listener(catalog));
		registry.rebuild();

		expect(registry.find("portkey", "gpt-6.2-sol")?.cost).toEqual(FREE);
		decided.add("portkey");
		expect(registry.find("portkey", "gpt-6.2-sol")?.cost).toEqual(PORTKEY);
	});

	test("rows are priced again only after invalidate, which reports reads it made stale", () => {
		const Registry = registryClass();
		const registry = new Registry();
		const prices: Record<string, ModelCost> = {};
		const catalog = pricer(prices);
		hookRegistry(Registry.prototype, listener(catalog));
		registry.rebuild();

		catalog.invalidate();
		expect(catalog.takeStale()).toBe(false);
		expect(registry.find("portkey", "gpt-6.2-sol")?.cost).toEqual(FREE);

		prices["gpt-6.2-sol"] = PORTKEY;
		expect(registry.find("portkey", "gpt-6.2-sol")?.cost).toEqual(FREE);
		catalog.invalidate();
		expect(catalog.takeStale()).toBe(true);
		expect(catalog.takeStale()).toBe(false);
		expect(registry.find("portkey", "gpt-6.2-sol")?.cost).toEqual(PORTKEY);
	});

	test("hooking twice wraps once; a removed listener stops seeing reads", () => {
		const Registry = registryClass();
		const registry = new Registry();
		registry.rebuild();
		const seen: string[] = [];
		const first = hookRegistry(Registry.prototype, {
			read: () => seen.push("first"),
			refreshed: async () => {},
			onError: () => {},
		});
		hookRegistry(Registry.prototype, {
			read: () => seen.push("second"),
			refreshed: async () => {},
			onError: () => {},
		});

		registry.getProviderModels("portkey");
		expect(seen).toEqual(["first", "second"]);
		first.remove();
		registry.getProviderModels("portkey");
		expect(seen).toEqual(["first", "second", "second"]);
	});

	test("a refresh resolves after the listener's refreshed work, which sees the registry", async () => {
		const Registry = registryClass();
		const registry = new Registry();
		const gate = Promise.withResolvers<void>();
		let seen: unknown;
		hookRegistry(Registry.prototype, {
			read: () => {},
			refreshed: async target => {
				await gate.promise;
				seen = target;
			},
			onError: () => {},
		});

		let done = false;
		const refresh = registry.refreshRuntimeProviders().then(() => {
			done = true;
		});
		for (let tick = 0; tick < 5; tick++) await Promise.resolve();
		expect(done).toBe(false);
		gate.resolve();
		await refresh;
		expect(seen).toBe(registry);
		expect(registry.refreshes).toBe(1);
	});

	test("listener failures reach onError and never fail the registry call", async () => {
		const Registry = registryClass();
		const registry = new Registry();
		registry.rebuild();
		const errors: string[] = [];
		hookRegistry(Registry.prototype, {
			read: () => {
				throw new Error("read broke");
			},
			refreshed: async () => {
				throw new Error("refresh broke");
			},
			onError: error => errors.push((error as Error).message),
		});

		expect(registry.getAll()).toHaveLength(4);
		await registry.refreshRuntimeProviders();
		expect(errors).toEqual(["read broke", "refresh broke"]);
	});

	test("methods a registry lacks are reported", () => {
		class Partial {
			getAll(): Row[] {
				return [];
			}
		}
		const hook = hookRegistry(Partial.prototype, listener(pricer()));
		expect(hook.missing).toEqual([
			"getAvailable",
			"getAvailableForProviders",
			"getProviderModels",
			"find",
			"refreshRuntimeProviders",
		]);
	});
});
