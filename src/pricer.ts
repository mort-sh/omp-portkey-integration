/**
 * Per-request Portkey rate cards for omp models, backed by the slug and pricing caches.
 *
 * `costFor` runs inside the provider stream hook and never waits on the network: it uses
 * whatever is cached and starts refreshes in the background. `warm` runs before a prompt and
 * may wait (briefly) so the first request of a session is already priced.
 */
import type { Api, Model, ModelCost, ServiceTier } from "@oh-my-pi/pi-ai";
import type { PortkeySettings } from "./config";
import { executionModeFor, type PortkeyPricingFile, resolvePortkeyCost } from "./pricing";
import { headerValue, PORTKEY_PROVIDER_HEADER, type PortkeyRoute, resolvePricingProvider, routeOf } from "./slugs";
import type { PricingStore, SlugStore } from "./store";

export interface PricerOptions {
	/** The settings in force; read on every use, so a change applies to the next request. */
	settings: () => PortkeySettings;
	pricing: PricingStore;
	slugs: SlugStore;
	/** Called once per distinct problem. */
	warn: (message: string) => void;
}

/** Request auth for a model, as omp's registry resolves it. */
export interface ModelAuth {
	apiKey?: string;
	headers?: Record<string, string>;
}

export class PortkeyPricer {
	readonly #settings: () => PortkeySettings;
	readonly #pricing: PricingStore;
	readonly #slugs: SlugStore;
	readonly #warn: (message: string) => void;
	readonly #warned = new Set<string>();
	/** omp provider → its `x-portkey-provider` header, for models whose own headers omit it. */
	readonly #providerSlugs = new Map<string, string>();
	/** Resolutions per pricing-file snapshot; a refreshed file is a new object and starts empty. */
	readonly #resolved = new WeakMap<PortkeyPricingFile, Map<string, ModelCost | undefined>>();

	constructor(options: PricerOptions) {
		this.#settings = options.settings;
		this.#pricing = options.pricing;
		this.#slugs = options.slugs;
		this.#warn = options.warn;
	}

	/** Remember a provider-level `x-portkey-provider` header (from resolved provider headers). */
	rememberProviderHeaders(provider: string, headers: Record<string, string> | undefined): void {
		const slug = headerValue(headers, PORTKEY_PROVIDER_HEADER);
		if (slug) this.#providerSlugs.set(provider, slug);
	}

	route(model: Model<Api>): PortkeyRoute | undefined {
		const route = routeOf(model.id, model.headers);
		if (route) return route;
		const slug = this.#providerSlugs.get(model.provider);
		return slug ? { slug, modelId: model.id } : undefined;
	}

	/** The Portkey rate card for one request, or undefined to keep the model's own cost. Never waits. */
	costFor(model: Model<Api>, serviceTier?: ServiceTier): ModelCost | undefined {
		return this.#cost(model, serviceTier, true);
	}

	/**
	 * The standard-tier rate card a model listing shows: cached data only, without warnings or
	 * background refreshes (listings read every row, often; requests and warm-ups refresh).
	 */
	listedCost(model: Model<Api>): ModelCost | undefined {
		return this.#cost(model, undefined, false);
	}

	#cost(model: Model<Api>, serviceTier: ServiceTier | undefined, request: boolean): ModelCost | undefined {
		const route = this.route(model);
		if (!route) {
			if (request) {
				this.#warnOnce(
					`route ${model.provider}`,
					`${model.provider}/${model.id}: no Portkey slug (no @slug/ id prefix or x-portkey-provider header); keeping omp's price`,
				);
			}
			return undefined;
		}
		const provider = this.#pricingProvider(model, route, request);
		if (!provider) return undefined;
		// Fresh data returns at once; stale or missing data starts a background refresh.
		if (request) void this.#pricing.get(provider, 0);
		const file = this.#pricing.peek(provider);
		if (!file) {
			if (request) {
				this.#warnOnce(
					`pricing ${provider}`,
					`Portkey pricing for "${provider}" is not available yet; ${model.provider}/${model.id} keeps omp's price`,
				);
			}
			return undefined;
		}
		let resolved = this.#resolved.get(file);
		if (!resolved) {
			resolved = new Map();
			this.#resolved.set(file, resolved);
		}
		const key = `${route.modelId}\u0000${executionModeFor(serviceTier) ?? "standard"}`;
		if (!resolved.has(key)) resolved.set(key, resolvePortkeyCost(file, route.modelId, { serviceTier })?.cost);
		const cost = resolved.get(key);
		if (!cost && request) {
			this.#warnOnce(
				`model ${provider}/${route.modelId}`,
				`no Portkey price for "${route.modelId}" in ${provider}.json; ${model.provider}/${model.id} keeps omp's price`,
			);
		}
		return cost;
	}

	/**
	 * Probe the model's slug and load its pricing file, waiting at most `waitMs` in total.
	 * Cached data short-circuits both steps, so this is cheap on every prompt after the first.
	 */
	async warm(model: Model<Api>, auth: ModelAuth, waitMs: number): Promise<void> {
		const deadline = Date.now() + waitMs;
		const route = routeOf(model.id, { ...model.headers, ...auth.headers }) ?? this.route(model);
		if (!route) return;
		if (route.slug.startsWith("@") && !this.#settings().slugProviders[route.slug] && model.baseUrl) {
			await this.#slugs.probe(
				{
					baseUrl: model.baseUrl,
					slug: route.slug,
					headers: { ...model.headers, ...auth.headers },
					apiKey: auth.apiKey,
				},
				deadline - Date.now(),
			);
		}
		const provider = this.#pricingProvider(model, route, false);
		if (provider) await this.#pricing.get(provider, deadline - Date.now());
	}

	/** Record the gateway's `x-portkey-provider` response header for the request's slug. */
	observe(model: Model<Api>, responseHeaders: Record<string, string>): void {
		const route = this.route(model);
		if (route && model.baseUrl) {
			this.#slugs.observe(model.baseUrl, route.slug, headerValue(responseHeaders, PORTKEY_PROVIDER_HEADER));
		}
	}

	#pricingProvider(model: Model<Api>, route: PortkeyRoute, warn = true): string | undefined {
		const facts = model.baseUrl ? this.#slugs.facts(model.baseUrl, route.slug) : {};
		const provider = resolvePricingProvider(route.slug, this.#settings().slugProviders, facts);
		if (!provider && warn) {
			const reason = facts.probed?.selfHosted
				? "is self-hosted (its models carry no owned_by), so public list prices do not apply"
				: "maps to no known Portkey provider";
			this.#warnOnce(
				`slug ${route.slug}`,
				`gateway slug ${route.slug} ${reason}; set slugProviders in portkey-integration.json to price it`,
			);
		}
		return provider;
	}

	#warnOnce(key: string, message: string): void {
		if (this.#warned.has(key)) return;
		this.#warned.add(key);
		this.#warn(message);
	}
}
