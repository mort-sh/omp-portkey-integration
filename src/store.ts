/**
 * Disk-backed caches for Portkey pricing files and slug probes.
 *
 * Both follow the same policy: data younger than the TTL is used as is; stale data is used
 * while a background refresh runs; missing data is fetched, but a caller waits at most a
 * short time for it. Failed refreshes keep whatever was cached and are not retried for a
 * while, so an offline machine never pays a network wait more than once per retry window.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { PortkeyPricingFile } from "./pricing";
import { type ProbeRequest, probeSlug, type SlugProbe } from "./probe";
import type { SlugFacts } from "./slugs";
import { isRecord } from "./type-guards";

export const PRICING_BASE_URL = "https://configs.portkey.ai/pricing";
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface StoreOptions {
	/** Cache directory (e.g. `~/.omp/agent/portkey-integration`). */
	dir: string;
	fetch?: typeof fetch;
	now?: () => number;
	ttlMs?: number;
	/** How long a failed refresh is not retried. */
	retryMs?: number;
	/** Hard limit on one network request. */
	requestTimeoutMs?: number;
	onError?: (message: string) => void;
}

interface CacheEntry<T> {
	fetchedAt: number;
	etag?: string;
	data: T;
}

/** Wait for `promise` at most `ms`; the promise keeps running past that. */
export async function waitAtMost(promise: Promise<unknown>, ms: number): Promise<void> {
	if (ms <= 0) return;
	const { promise: elapsed, resolve } = Promise.withResolvers<void>();
	const timer = setTimeout(resolve, ms);
	await Promise.race([promise, elapsed]);
	clearTimeout(timer);
}

abstract class RefreshingCache {
	protected readonly fetchImpl: typeof fetch;
	protected readonly now: () => number;
	protected readonly ttlMs: number;
	protected readonly requestTimeoutMs: number;
	readonly #retryMs: number;
	readonly #onError: (message: string) => void;
	readonly #inflight = new Map<string, Promise<void>>();
	readonly #failedAt = new Map<string, number>();
	#revision = 0;

	/** Bumped whenever a refresh brings new data (a renewed timestamp is not new data). */
	get revision(): number {
		return this.#revision;
	}

	constructor(options: StoreOptions) {
		this.fetchImpl = options.fetch ?? fetch;
		this.now = options.now ?? Date.now;
		this.ttlMs = options.ttlMs ?? DAY_MS;
		this.#retryMs = options.retryMs ?? RETRY_MS;
		this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
		this.#onError = options.onError ?? (() => {});
	}

	/** Run `work` for `key` unless it is already running or failed within the retry window. */
	protected runRefresh(key: string, work: () => Promise<void>): Promise<void> {
		const running = this.#inflight.get(key);
		if (running) return running;
		const failedAt = this.#failedAt.get(key);
		if (failedAt !== undefined && this.now() - failedAt < this.#retryMs) return Promise.resolve();
		const task = work()
			.then(() => void this.#failedAt.delete(key))
			.catch(error => {
				this.#failedAt.set(key, this.now());
				this.#onError(`${key}: ${error instanceof Error ? error.message : String(error)}`);
			})
			.finally(() => this.#inflight.delete(key));
		this.#inflight.set(key, task);
		return task;
	}

	protected isFresh(entry: CacheEntry<unknown> | undefined): boolean {
		return entry !== undefined && this.now() - entry.fetchedAt < this.ttlMs;
	}

	protected changed(): void {
		this.#revision++;
	}
}

/** Portkey pricing files, one per Portkey provider, cached as `<dir>/pricing/<provider>.json`. */
export class PricingStore extends RefreshingCache {
	readonly #dir: string;
	readonly #baseUrl: string;
	readonly #entries = new Map<string, CacheEntry<PortkeyPricingFile> | undefined>();

	constructor(options: StoreOptions & { baseUrl?: string }) {
		super(options);
		this.#dir = path.join(options.dir, "pricing");
		this.#baseUrl = (options.baseUrl ?? PRICING_BASE_URL).replace(/\/+$/, "");
	}

	/** Cached data (memory, then disk), fresh or stale; never touches the network. */
	peek(provider: string): PortkeyPricingFile | undefined {
		return this.#entry(provider)?.data;
	}

	/**
	 * Data for `provider`: fresh data as is; stale data immediately with a background refresh;
	 * missing data after waiting at most `waitMs` for a fetch. Undefined when nothing arrived.
	 */
	async get(provider: string, waitMs: number): Promise<PortkeyPricingFile | undefined> {
		if (!isProviderName(provider)) return undefined;
		const entry = this.#entry(provider);
		if (this.isFresh(entry)) return entry!.data;
		const refresh = this.refresh(provider);
		if (!entry) await waitAtMost(refresh, waitMs);
		return this.peek(provider);
	}

	/** Conditional fetch (`If-None-Match`); a 304 only renews the timestamp. */
	refresh(provider: string): Promise<void> {
		if (!isProviderName(provider)) return Promise.resolve();
		return this.runRefresh(`pricing/${provider}`, async () => {
			const cached = this.#entry(provider);
			const headers: Record<string, string> = { Accept: "application/json" };
			if (cached?.etag) headers["If-None-Match"] = cached.etag;
			const response = await this.fetchImpl(`${this.#baseUrl}/${provider}.json`, {
				headers,
				signal: AbortSignal.timeout(this.requestTimeoutMs),
			});
			if (response.status === 304 && cached) {
				this.#store(provider, { ...cached, fetchedAt: this.now() });
				return;
			}
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const data: unknown = await response.json();
			if (!isRecord(data)) throw new Error("pricing file is not a JSON object");
			this.#store(provider, {
				fetchedAt: this.now(),
				etag: response.headers.get("etag") ?? undefined,
				data,
			});
			this.changed();
		});
	}

	#entry(provider: string): CacheEntry<PortkeyPricingFile> | undefined {
		if (!this.#entries.has(provider)) {
			const raw = readJson(this.#file(provider));
			const entry =
				isRecord(raw) && typeof raw.fetchedAt === "number" && isRecord(raw.data)
					? {
							fetchedAt: raw.fetchedAt,
							etag: typeof raw.etag === "string" ? raw.etag : undefined,
							data: raw.data,
						}
					: undefined;
			this.#entries.set(provider, entry);
		}
		return this.#entries.get(provider);
	}

	#store(provider: string, entry: CacheEntry<PortkeyPricingFile>): void {
		this.#entries.set(provider, entry);
		writeJsonAtomic(this.#file(provider), entry);
	}

	#file(provider: string): string {
		return path.join(this.#dir, `${provider}.json`);
	}
}

/** Slug probes and observed response headers, keyed by gateway base URL and slug, cached in `<dir>/slugs.json`. */
export class SlugStore extends RefreshingCache {
	readonly #file: string;
	#probes: Record<string, CacheEntry<SlugProbe>> | undefined;
	readonly #observed = new Map<string, string>();

	constructor(options: StoreOptions) {
		super(options);
		this.#file = path.join(options.dir, "slugs.json");
	}

	/** Everything known about `slug` on the gateway at `baseUrl`; stale probes still count. */
	facts(baseUrl: string, slug: string): SlugFacts {
		const key = slugKey(baseUrl, slug);
		return { probed: this.#load()[key]?.data, observed: this.#observed.get(key) };
	}

	/** Record the `x-portkey-provider` response header of a real request through `slug`. */
	observe(baseUrl: string, slug: string, provider: string | undefined): void {
		const value = provider?.trim().toLowerCase();
		if (value) this.#observed.set(slugKey(baseUrl, slug), value);
	}

	/** Probe `request.slug` unless a fresh probe is cached; waits at most `waitMs` for the answer. */
	async probe(request: ProbeRequest, waitMs: number): Promise<void> {
		const key = slugKey(request.baseUrl, request.slug);
		if (this.isFresh(this.#load()[key])) return;
		await waitAtMost(
			this.runRefresh(`slug ${request.slug}`, async () => {
				const result = await probeSlug(request, this.fetchImpl, AbortSignal.timeout(this.requestTimeoutMs));
				if (!result) throw new Error("gateway returned no model list");
				const probes = this.#load();
				probes[key] = { fetchedAt: this.now(), data: result };
				writeJsonAtomic(this.#file, probes);
				this.changed();
			}),
			waitMs,
		);
	}

	#load(): Record<string, CacheEntry<SlugProbe>> {
		if (!this.#probes) {
			const raw = readJson(this.#file);
			const probes: Record<string, CacheEntry<SlugProbe>> = {};
			if (isRecord(raw)) {
				for (const [key, value] of Object.entries(raw)) {
					const data = isRecord(value) ? value.data : undefined;
					if (!isRecord(value) || typeof value.fetchedAt !== "number" || !isRecord(data)) continue;
					probes[key] = {
						fetchedAt: value.fetchedAt,
						data: {
							provider: typeof data.provider === "string" ? data.provider : undefined,
							selfHosted: data.selfHosted === true,
						},
					};
				}
			}
			this.#probes = probes;
		}
		return this.#probes;
	}
}

function slugKey(baseUrl: string, slug: string): string {
	return `${baseUrl.replace(/\/+$/, "")} ${slug}`;
}

/** Portkey provider ids are lowercase slugs; anything else never becomes a URL or file name. */
function isProviderName(provider: string): boolean {
	return /^[a-z0-9][a-z0-9-]*$/.test(provider);
}

function readJson(file: string): unknown {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
}

function writeJsonAtomic(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(temp, JSON.stringify(value));
	fs.renameSync(temp, file);
}
