/**
 * Portkey Integration — Portkey AI gateway integrations for omp.
 *
 * Cost propagation: omp prices a request from `model.cost` when the provider stream ends and records
 * that cost on the assistant message; the footer, `/session`, subagent totals and the `/stats` dashboard
 * all sum the recorded value, and nothing reprices it later. Portkey-routed models usually
 * have no price (discovered rows are $0) or the wrong upstream's price, so this extension
 * installs a provider `stream` hook on every Portkey-routed provider. The hook swaps in the
 * model's rate card from Portkey's public pricing database and hands the request to omp's
 * built-in adapter, which then computes and records the right cost itself. A request sent before
 * the rate card was cached is repriced when its reply ends, if the card has arrived by then.
 *
 * Listings (`/model`, `omp models`) show the catalog rows' own prices, so the same rate cards
 * are also written onto those rows as the registry hands them out (`registry-hook.ts`).
 *
 * `/portkey` (`command.ts`) changes the settings in a panel; each saved change is applied at once, as a restart would
 * apply it: every provider is decided again and the catalog is rebuilt.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, Context, Model, ServiceTier, StreamOptions } from "@oh-my-pi/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@oh-my-pi/pi-coding-agent";
import { CatalogPricer } from "./catalog";
import { COMMAND_DESCRIPTION, COMMAND_NAME, portkeyCommand } from "./command";
import { type LoadedSettings, loadSettings, type PortkeySettings } from "./config";
import { delegateStream } from "./delegate";
import { decideProvider } from "./detect";
import { type ModelAuth, PortkeyPricer } from "./pricer";
import { hookRegistry } from "./registry-hook";
import { repriceOnDone } from "./reprice";
import { PricingStore, SlugStore, waitAtMost } from "./store";
import { isRecord } from "./type-guards";

/** Longest a prompt waits for a cold slug probe plus pricing download before it is sent unpriced. */
const PROMPT_WAIT_MS = 2_500;
/** Background warm-up budget per model at session start (not awaited by anything). */
const PREFETCH_WAIT_MS = 20_000;
/** Longest a runtime provider refresh waits for provider decisions (header resolution, no network). */
const DECIDE_WAIT_MS = 250;

type ModelRegistry = ExtensionContext["modelRegistry"];

export default function portkeyIntegration(pi: ExtensionAPI): void {
	const warn = (message: string) => pi.logger.warn(`portkey-integration: ${message}`);
	const agentDir = getAgentDir();
	const settingsFile = path.join(agentDir, "portkey-integration.json");
	const loaded = loadSettings(settingsFile);
	for (const problem of loaded.problems) warn(problem);
	/** The settings in force; `/portkey` replaces them when it saves the file. */
	let settings: PortkeySettings = loaded.settings;

	const cacheDir = path.join(agentDir, "portkey-integration");
	const pricing = new PricingStore({ dir: cacheDir, onError: warn });
	const slugs = new SlugStore({ dir: cacheDir, onError: warn });
	const pricer = new PortkeyPricer({ settings: () => settings, pricing, slugs, warn });
	/** omp provider → Portkey-routed and priced; providers still waiting for their models are absent. */
	const priced = new Map<string, boolean>();
	/** Providers whose requests go through the stream hook. */
	const hooked = new Set<string>();
	const catalog = new CatalogPricer<Model<Api>>({
		priced: provider => priced.get(provider) === true,
		costOf: model => pricer.listedCost(model),
	});

	const stream = (model: Model<Api>, context: Context, options: StreamOptions) => {
		// Options arrive mapped for the model's api; the OpenAI ones carry the request's service tier.
		const { serviceTier } = options as StreamOptions & { serviceTier?: ServiceTier };
		// A provider no longer priced (excluded since it was hooked) goes to omp's adapter as if it had no hook.
		const costNow = () => (priced.get(model.provider) === true ? pricer.costFor(model, serviceTier) : undefined);
		const cost = costNow();
		const onResponse = options.onResponse;
		const reply = delegateStream(cost ? { ...model, cost } : model, context, {
			...options,
			onResponse: (response, responseModel, signal) => {
				pricer.observe(model, response.headers);
				return onResponse?.(response, responseModel, signal);
			},
		});
		return repriceOnDone(reply, model, cost, costNow);
	};

	/**
	 * The model's complete request headers (omp resolves configured headers lazily) and its key. A key lookup that
	 * throws (a failing key command, an OAuth refresh) counts as no key: pricing must never fail the prompt.
	 */
	const authFor = async (registry: ModelRegistry, model: Model<Api>): Promise<ModelAuth> => {
		const [auth, headers] = await Promise.all([
			registry.getApiKeyAndHeaders(model).catch(() => undefined),
			registry.resolveModelHeaders(model).catch(() => undefined),
		]);
		if (!auth?.ok) return { headers };
		return { apiKey: auth.apiKey, headers: { ...auth.headers, ...headers } };
	};

	/**
	 * Decide once whether `provider` is Portkey-routed and priced, into `decisions`; a provider without models yet stays
	 * undecided.
	 */
	const decide = async (
		registry: ModelRegistry,
		provider: string,
		models: readonly Model<Api>[],
		decisions = priced,
	) => {
		if (decisions.has(provider)) return;
		if (settings.excludeProviders.includes(provider)) {
			decisions.set(provider, false);
			return;
		}
		// Configured headers are not on model objects; resolving them is what the first request
		// to the provider would do anyway (command-backed values are cached per process).
		const headers = models.some(model => model.resolveHeaders)
			? await registry.getProviderHeaders(provider).catch(() => undefined)
			: undefined;
		if (decisions.has(provider)) return;
		const decision = decideProvider(provider, models, settings, headers);
		if (decision.pending) return;
		if (decision.reason) warn(`not pricing provider "${provider}": ${decision.reason}`);
		if (decision.hook) {
			pricer.rememberProviderHeaders(provider, headers);
			catalog.invalidate();
		}
		decisions.set(provider, decision.hook);
	};

	/** Send a priced provider's requests through the stream hook (once; a hook is never removed). */
	const hookIfPriced = (provider: string) => {
		if (priced.get(provider) !== true || hooked.has(provider)) return;
		hooked.add(provider);
		pi.registerProvider(provider, { stream });
	};

	const consider = async (registry: ModelRegistry, provider: string, models: readonly Model<Api>[]) => {
		await decide(registry, provider, models);
		hookIfPriced(provider);
	};

	/** Every provider with models, grouped as `decide` takes them. */
	const providersOf = (models: readonly Model<Api>[]): Map<string, Model<Api>[]> => {
		const byProvider = new Map<string, Model<Api>[]>();
		for (const model of models) {
			const list = byProvider.get(model.provider);
			if (list) list.push(model);
			else byProvider.set(model.provider, [model]);
		}
		return byProvider;
	};

	/**
	 * Decide the configured providers without composing the whole catalog: this runs inside omp's
	 * runtime provider refresh, which `omp models` awaits right before it renders, and which a
	 * session awaits before its first frame.
	 */
	const decideConfigured = async (registry: ModelRegistry) => {
		const providers = new Set([
			...configuredProviders(registry.modelsConfigPath()),
			...registry.getDiscoverableProviders(),
			...settings.includeProviders,
		]);
		await Promise.all(
			[...providers].map(provider => decide(registry, provider, registry.getProviderModels(provider))),
		);
	};

	/** Rebuild the catalog when prices changed after views read it, so they read priced rows again. */
	const refreshViews = (registry: ModelRegistry) => {
		if (!catalog.takeStale()) return;
		registry
			.reapplyModelPolicies()
			.catch(error =>
				warn(`rebuilding the model catalog failed: ${error instanceof Error ? error.message : String(error)}`),
			);
	};

	/** Await `work`; when it brought new pricing data or slug facts, price the catalog rows again. */
	const repricing = async (registry: ModelRegistry, work: Promise<unknown> | undefined) => {
		const before = pricing.revision + slugs.revision;
		await work;
		if (pricing.revision + slugs.revision !== before) catalog.invalidate();
		refreshViews(registry);
	};

	/** One warm-up per distinct gateway slug among the priced providers' models. */
	const prefetch = async (registry: ModelRegistry, models: readonly Model<Api>[]) => {
		const seen = new Set<string>();
		const warmups: Promise<void>[] = [];
		for (const model of models) {
			if (priced.get(model.provider) !== true) continue;
			const route = pricer.route(model);
			const key = route ? `${model.baseUrl} ${route.slug}` : undefined;
			if (!key || seen.has(key)) continue;
			seen.add(key);
			warmups.push(authFor(registry, model).then(auth => pricer.warm(model, auth, PREFETCH_WAIT_MS)));
		}
		await Promise.allSettled(warmups);
	};

	const listingErrors = new Set<string>();
	const listingError = (error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		if (listingErrors.has(message)) return;
		listingErrors.add(message);
		warn(`pricing model listings failed: ${message}`);
	};
	const hook = hookRegistry<ModelRegistry>(pi.pi.ModelRegistry.prototype, {
		read: result => catalog.apply(result),
		// Decisions keep running past the wait and price rows once they land.
		refreshed: registry => waitAtMost(decideConfigured(registry).catch(listingError), DECIDE_WAIT_MS),
		onError: listingError,
	});
	if (hook.missing.length > 0) {
		warn(`omp's model registry has no ${hook.missing.join(", ")}; model listings may show omp's own prices`);
	}

	pi.on("session_start", async (_event, ctx) => {
		const registry = ctx.modelRegistry;
		const models = registry.getAll("all");
		for (const [provider, providerModels] of providersOf(models)) await consider(registry, provider, providerModels);
		void repricing(registry, prefetch(registry, models));
	});

	/**
	 * Put the settings `/portkey` saved in force, as a restart would: decide every provider again under them (the old
	 * decisions stay in force until the new ones are made), hook the newly priced ones, and price the catalog again.
	 */
	const applySettings = async (next: LoadedSettings, registry: ModelRegistry) => {
		for (const problem of next.problems) warn(problem);
		settings = next.settings;
		const decisions = new Map<string, boolean>();
		const models = registry.getAll("all");
		for (const [provider, providerModels] of providersOf(models)) {
			await decide(registry, provider, providerModels, decisions);
		}
		priced.clear();
		for (const [provider, hook] of decisions) priced.set(provider, hook);
		for (const provider of decisions.keys()) hookIfPriced(provider);
		catalog.invalidate();
		void repricing(registry, prefetch(registry, models));
	};

	pi.registerCommand(COMMAND_NAME, {
		description: COMMAND_DESCRIPTION,
		handler: portkeyCommand({
			file: settingsFile,
			apply: (next, ctx) => applySettings(next, ctx.modelRegistry),
			report: text =>
				pi.sendMessage({
					customType: "portkey-integration",
					content: text,
					display: true,
					excludeFromContext: true,
				}),
		}),
	});

	pi.on("before_agent_start", async (_event, ctx) => {
		const model = ctx.model;
		if (!model) return;
		const registry = ctx.modelRegistry;
		await consider(registry, model.provider, registry.getProviderModels(model.provider));
		const warm =
			priced.get(model.provider) === true
				? authFor(registry, model).then(auth => pricer.warm(model, auth, PROMPT_WAIT_MS))
				: undefined;
		await repricing(registry, warm);
	});

	pi.on("session_shutdown", () => hook.remove());
}

/** Provider names in omp's models.yml (or models.json); none when it is missing or unreadable. */
function configuredProviders(file: string): string[] {
	try {
		const config: unknown = Bun.YAML.parse(fs.readFileSync(file, "utf8"));
		return isRecord(config) && isRecord(config.providers) ? Object.keys(config.providers) : [];
	} catch {
		return [];
	}
}
