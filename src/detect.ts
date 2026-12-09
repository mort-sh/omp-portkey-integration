/**
 * Which omp providers route through a Portkey gateway and can be priced by this extension.
 */
import type { PortkeySettings } from "./config";
import { hasPortkeyHeaders } from "./slugs";

/** Apis whose built-in adapters `delegate.ts` can call; must match its switch. */
export const SUPPORTED_APIS: Readonly<Record<string, true>> = {
	"openai-responses": true,
	"openai-completions": true,
	"anthropic-messages": true,
};

/** The fields of an omp model detection reads. */
export interface DetectableModel {
	provider: string;
	id: string;
	api: string;
	kind?: string;
	headers?: Record<string, string>;
}

export interface ProviderDecision {
	provider: string;
	/** Hook the provider's requests. */
	hook: boolean;
	/** Portkey-routed, but no chat models are loaded yet (discovery pending); decide again later. */
	pending?: boolean;
	/** Why a Portkey provider is not hooked; undefined for hooked and non-Portkey providers. */
	reason?: string;
}

/**
 * Decide for one provider from its current models and its resolved request headers (omp
 * keeps configured headers off model objects until a request resolves them). A provider is
 * Portkey-routed when those headers include an `x-portkey-*` header, when any model has an
 * `@slug/` id, or when it is in `includeProviders`; `excludeProviders` always wins. Only chat
 * models are streamed, so only their apis must be ones the extension can hand back to omp.
 */
export function decideProvider(
	provider: string,
	models: readonly DetectableModel[],
	settings: PortkeySettings,
	resolvedHeaders?: Record<string, string>,
): ProviderDecision {
	if (settings.excludeProviders.includes(provider)) return { provider, hook: false };
	const portkey =
		settings.includeProviders.includes(provider) ||
		hasPortkeyHeaders(resolvedHeaders) ||
		models.some(model => hasPortkeyHeaders(model.headers) || model.id.startsWith("@"));
	if (!portkey) return { provider, hook: false };
	const chat = models.filter(model => model.kind === undefined || model.kind === "chat" || model.kind === "tiny");
	if (chat.length === 0) return { provider, hook: false, pending: true };
	const unsupported = [...new Set(chat.map(model => model.api).filter(api => !SUPPORTED_APIS[api]))];
	if (unsupported.length > 0) {
		return { provider, hook: false, reason: `unsupported api ${unsupported.join(", ")}` };
	}
	return { provider, hook: true };
}
