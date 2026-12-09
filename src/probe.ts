/**
 * Gateway probe: `GET <baseUrl>/models` scoped to one slug. The gateway answers with an
 * `x-portkey-provider` response header naming the provider type behind the slug, and the
 * rows' `owned_by` tells a catalog provider (set) from a self-hosted OpenAI-compatible host
 * (absent everywhere).
 */
import { headerValue, PORTKEY_PROVIDER_HEADER } from "./slugs";
import { isRecord } from "./type-guards";

export interface SlugProbe {
	provider?: string;
	selfHosted: boolean;
}

export interface ProbeRequest {
	baseUrl: string;
	slug: string;
	/** The omp provider's resolved request headers (Portkey key, config, …). */
	headers?: Record<string, string>;
	/** The omp provider's API key; sent as a bearer token unless a Portkey key header is already present. */
	apiKey?: string;
}

/** Headers for a probe: the provider's own, scoped to `slug`, with the key as bearer when no Portkey key header is set. */
export function probeHeaders(request: ProbeRequest): Record<string, string> {
	const headers: Record<string, string> = {};
	for (const [key, value] of Object.entries(request.headers ?? {})) {
		if (key.toLowerCase() !== PORTKEY_PROVIDER_HEADER) headers[key] = value;
	}
	headers[PORTKEY_PROVIDER_HEADER] = request.slug;
	const hasKey = headerValue(headers, "x-portkey-api-key") ?? headerValue(headers, "authorization");
	if (!hasKey && request.apiKey) headers.Authorization = `Bearer ${request.apiKey}`;
	return headers;
}

/** Probe one slug; undefined when the gateway did not answer with a model list. */
export async function probeSlug(
	request: ProbeRequest,
	fetchImpl: typeof fetch,
	signal?: AbortSignal,
): Promise<SlugProbe | undefined> {
	const url = `${request.baseUrl.replace(/\/+$/, "")}/models`;
	const response = await fetchImpl(url, { headers: probeHeaders(request), signal });
	if (!response.ok) return undefined;
	const body: unknown = await response.json();
	const rows = isRecord(body) && Array.isArray(body.data) ? body.data : undefined;
	if (!rows) return undefined;
	const provider = response.headers.get(PORTKEY_PROVIDER_HEADER)?.trim().toLowerCase() || undefined;
	const selfHosted = rows.length > 0 && rows.every(row => !isRecord(row) || row.owned_by == null);
	return { provider, selfHosted };
}
