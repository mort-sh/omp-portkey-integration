/**
 * Portkey prices on omp's catalog rows, so `/model` and `omp models` show what a request costs.
 *
 * Rows are priced in place as the registry hands them out (see `registry-hook.ts`): readers
 * keep row identity, and rows of a rebuilt catalog are priced on their first read. A row is
 * re-priced only after `invalidate`, when what the prices come from has changed.
 */
import type { ModelCost } from "@oh-my-pi/pi-ai";

/** The fields of an omp model row pricing reads and writes. */
export interface PricedRow {
	provider: string;
	cost: ModelCost;
}

export interface CatalogPricerOptions<Row extends PricedRow> {
	/** Whether the provider's rows are priced (it is Portkey-routed and hooked). */
	priced(provider: string): boolean;
	/** Portkey's rate card for the row, or undefined to keep the row's own price. Never waits. */
	costOf(row: Row): ModelCost | undefined;
}

export class CatalogPricer<Row extends PricedRow> {
	readonly #options: CatalogPricerOptions<Row>;
	/** Row → the generation it was last priced in. */
	readonly #pricedIn = new WeakMap<Row, number>();
	#generation = 0;
	/** Rows were handed out since the last `invalidate`. */
	#read = false;
	/** Prices changed after rows were handed out; views built from them may show old prices. */
	#stale = false;

	constructor(options: CatalogPricerOptions<Row>) {
		this.#options = options;
	}

	/** Price one registry read result: a row, an array of rows, or anything else (ignored). */
	apply(result: unknown): void {
		if (Array.isArray(result)) {
			for (const row of result) this.#price(row);
		} else if (isRow(result)) {
			this.#price(result as Row);
		}
	}

	/** What prices come from changed (a provider was decided, pricing data loaded): price every row again. */
	invalidate(): void {
		this.#generation++;
		if (this.#read) this.#stale = true;
		this.#read = false;
	}

	/** True once after an `invalidate` that followed a read: rebuild the catalog so cached views re-read it. */
	takeStale(): boolean {
		const stale = this.#stale;
		this.#stale = false;
		return stale;
	}

	#price(row: Row): void {
		this.#read = true;
		if (!this.#options.priced(row.provider) || this.#pricedIn.get(row) === this.#generation) return;
		this.#pricedIn.set(row, this.#generation);
		const cost = this.#options.costOf(row);
		// Assign a new card: catalog rows may share one cost object.
		if (cost && !Bun.deepEquals(row.cost, cost)) row.cost = cost;
	}
}

function isRow(value: unknown): value is PricedRow {
	return typeof value === "object" && value !== null && "provider" in value && "cost" in value;
}
