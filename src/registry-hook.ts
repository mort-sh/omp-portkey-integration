/**
 * Observe omp's model registry from outside: every model row its public read methods return,
 * and the end of every runtime provider refresh.
 *
 * omp gives extensions no way to set the catalog price of a model it discovers, and it
 * rebuilds its model rows on every catalog refresh, so a one-time edit of the rows is lost.
 * The read methods are where every view (`/model`, `omp models`, model resolution) gets its
 * rows, so a listener that sees each read's result can price each rebuild's rows on their
 * first read. The methods are wrapped on the registry class's prototype, once per process, so
 * the hook also covers registries created before the extension loaded (`omp models` builds
 * its own and never starts a session).
 */

/** Registry methods returning model rows: one row, an array of rows, or undefined. */
export const READ_METHODS = [
	"getAll",
	"getAvailable",
	"getAvailableForProviders",
	"getProviderModels",
	"find",
] as const;
/** Runs after extension providers are registered and before `omp models` renders or a session resolves its model. */
export const REFRESH_METHOD = "refreshRuntimeProviders";

export interface RegistryListener<Registry> {
	/** Sees the result of every read method call before the caller does. */
	read(result: unknown): void;
	/** Runs after every runtime provider refresh; the refresh resolves once this does. */
	refreshed(registry: Registry): Promise<void>;
	/** A `read` or `refreshed` failure; the registry call itself still succeeds. */
	onError(error: unknown): void;
}

export interface RegistryHook {
	/** Hooked methods the prototype does not have (renamed in another omp version). */
	missing: string[];
	/** Stop calling the listener; the wrappers stay and cost one empty loop per call. */
	remove(): void;
}

const STATE = Symbol.for("omp-portkey-integration.registry-hook");

type Method = (this: unknown, ...args: unknown[]) => unknown;

interface HookState {
	listeners: Set<RegistryListener<unknown>>;
	missing: string[];
}

/** Attach `listener` to every instance of the class owning `prototype`; wraps its methods on first use. */
export function hookRegistry<Registry>(prototype: object, listener: RegistryListener<Registry>): RegistryHook {
	// A class prototype is an object of methods; it is indexed by name to wrap them.
	const target = prototype as Record<PropertyKey, unknown>;
	let state = target[STATE] as HookState | undefined;
	if (!state) {
		state = install(target);
		Object.defineProperty(target, STATE, { value: state });
	}
	const { listeners } = state;
	listeners.add(listener);
	return { missing: state.missing, remove: () => void listeners.delete(listener) };
}

function install(target: Record<PropertyKey, unknown>): HookState {
	const listeners = new Set<RegistryListener<unknown>>();
	const missing: string[] = [];
	for (const name of READ_METHODS) {
		const original = target[name];
		if (typeof original !== "function") {
			missing.push(name);
			continue;
		}
		const read = original as Method;
		target[name] = function (this: unknown, ...args: unknown[]) {
			const result = read.apply(this, args);
			for (const listener of listeners) {
				try {
					listener.read(result);
				} catch (error) {
					listener.onError(error);
				}
			}
			return result;
		};
	}
	const original = target[REFRESH_METHOD];
	if (typeof original === "function") {
		const refresh = original as Method;
		target[REFRESH_METHOD] = async function (this: unknown, ...args: unknown[]) {
			const result = await refresh.apply(this, args);
			await Promise.all(
				[...listeners].map(listener => listener.refreshed(this).catch(error => listener.onError(error))),
			);
			return result;
		};
	} else {
		missing.push(REFRESH_METHOD);
	}
	return { listeners, missing };
}
