/** True for plain JSON objects (not arrays or null). Fields stay `unknown`; check each one you read. */
export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
