/**
 * Portkey Integration — Portkey AI gateway integrations for omp.
 *
 * Cost propagation: omp prices a request from `model.cost` when the provider stream ends and
 * records that cost on the assistant message; the footer, session stats and subagent totals
 * all sum the recorded value, and nothing reprices it later. Portkey-routed models usually
 * have no price (discovered rows are $0) or the wrong upstream's price, so this extension
 * installs a provider `stream` hook on every Portkey-routed provider. The hook swaps in the
 * model's rate card from Portkey's public pricing database and hands the request to omp's
 * built-in adapter, which then computes and records the right cost itself.
 */
import * as path from "node:path";
import type { Api, Context, Model, ServiceTier, StreamOptions } from "@oh-my-pi/pi-ai";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@oh-my-pi/pi-coding-agent";
import { loadSettings } from "./config";
import { delegateStream } from "./delegate";
import { decideProvider } from "./detect";
import { type ModelAuth, PortkeyPricer } from "./pricer";
import { PricingStore, SlugStore } from "./store";

/** Longest a prompt waits for a cold slug probe plus pricing download before it is sent unpriced. */
const PROMPT_WAIT_MS = 2_500;
/** Background warm-up budget per model at session start (not awaited by anything). */
const PREFETCH_WAIT_MS = 20_000;

type ModelRegistry = ExtensionContext["modelRegistry"];

export default function portkeyIntegration(pi: ExtensionAPI): void {
	const warn = (message: string) => pi.logger.warn(`portkey-integration: ${message}`);
	const agentDir = getAgentDir();
	const { settings, problems } = loadSettings(path.join(agentDir, "portkey-integration.json"));
	for (const problem of problems) warn(problem);

	const cacheDir = path.join(agentDir, "portkey-integration");
	const pricer = new PortkeyPricer({
		settings,
		pricing: new PricingStore({ dir: cacheDir, onError: warn }),
		slugs: new SlugStore({ dir: cacheDir, onError: warn }),
		warn,
	});
	/** omp provider → hooked; providers still waiting for their models are absent. */
	const decided = new Map<string, boolean>();

	const stream = (model: Model<Api>, context: Context, options: StreamOptions) => {
		// Options arrive mapped for the model's api; the OpenAI ones carry the request's service tier.
		const { serviceTier } = options as StreamOptions & { serviceTier?: ServiceTier };
		const cost = pricer.costFor(model, serviceTier);
		const onResponse = options.onResponse;
		return delegateStream(cost ? { ...model, cost } : model, context, {
			...options,
			onResponse: (response, responseModel, signal) => {
				pricer.observe(model, response.headers);
				return onResponse?.(response, responseModel, signal);
			},
		});
	};

	/** The model's complete request headers (omp resolves configured headers lazily) and its key. */
	const authFor = async (registry: ModelRegistry, model: Model<Api>): Promise<ModelAuth> => {
		const [auth, headers] = await Promise.all([
			registry.getApiKeyAndHeaders(model),
			registry.resolveModelHeaders(model).catch(() => undefined),
		]);
		if (!auth.ok) return { headers };
		return { apiKey: auth.apiKey, headers: { ...auth.headers, ...headers } };
	};

	const consider = async (registry: ModelRegistry, provider: string, models: readonly Model<Api>[]) => {
		if (decided.has(provider) || settings.excludeProviders.includes(provider)) return;
		// Configured headers are not on model objects; resolving them is what the first request
		// to the provider would do anyway (command-backed values are cached per process).
		const headers = models.some(model => model.resolveHeaders)
			? await registry.getProviderHeaders(provider).catch(() => undefined)
			: undefined;
		const decision = decideProvider(provider, models, settings, headers);
		// A provider whose models have not been discovered yet is decided once they are.
		if (decision.pending) return;
		if (!decision.hook) {
			if (decision.reason) warn(`not pricing provider "${provider}": ${decision.reason}`);
			decided.set(provider, false);
			return;
		}
		decided.set(provider, true);
		pricer.rememberProviderHeaders(provider, headers);
		pi.registerProvider(provider, { stream });
	};

	/** One warm-up per distinct gateway slug among the hooked providers' models. */
	const prefetch = async (registry: ModelRegistry, models: readonly Model<Api>[]) => {
		const seen = new Set<string>();
		const warmups: Promise<void>[] = [];
		for (const model of models) {
			if (decided.get(model.provider) !== true) continue;
			const route = pricer.route(model);
			const key = route ? `${model.baseUrl} ${route.slug}` : undefined;
			if (!key || seen.has(key)) continue;
			seen.add(key);
			warmups.push(authFor(registry, model).then(auth => pricer.warm(model, auth, PREFETCH_WAIT_MS)));
		}
		await Promise.allSettled(warmups);
	};

	pi.on("session_start", async (_event, ctx) => {
		const registry = ctx.modelRegistry;
		const models = registry.getAll("all");
		const byProvider = new Map<string, Model<Api>[]>();
		for (const model of models) {
			const list = byProvider.get(model.provider);
			if (list) list.push(model);
			else byProvider.set(model.provider, [model]);
		}
		for (const [provider, providerModels] of byProvider) await consider(registry, provider, providerModels);
		void prefetch(registry, models);
	});

	pi.on("before_agent_start", async (_event, ctx) => {
		const model = ctx.model;
		if (!model) return;
		const registry = ctx.modelRegistry;
		await consider(registry, model.provider, registry.getProviderModels(model.provider));
		if (decided.get(model.provider) === true)
			await pricer.warm(model, await authFor(registry, model), PROMPT_WAIT_MS);
	});
}
