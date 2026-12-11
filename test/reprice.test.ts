import { describe, expect, test } from "bun:test";
import type { Api, AssistantMessage, Model, ModelCost, Usage } from "@oh-my-pi/pi-ai";
import { AssistantMessageEventStream } from "@oh-my-pi/pi-ai/utils/event-stream";
import { repriceOnDone } from "../src/reprice";

const FREE: ModelCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const PORTKEY: ModelCost = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };
const MODEL = { provider: "portkey", id: "gpt-6.2-sol", api: "openai-responses", cost: FREE } as unknown as Model<Api>;

function reply(): AssistantMessage {
	const usage = {
		input: 1_000_000,
		output: 100_000,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 1_100_000,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	} as Usage;
	return { role: "assistant", content: [], usage, stopReason: "stop", timestamp: 0 } as unknown as AssistantMessage;
}

/** Push a completed reply through the stream; return the delivered `done` message and `result()`. */
async function finish(stream: AssistantMessageEventStream, message: AssistantMessage) {
	stream.push({ type: "done", reason: "stop", message });
	let delivered: AssistantMessage | undefined;
	for await (const event of stream) if (event.type === "done") delivered = event.message;
	return { delivered, result: await stream.result() };
}

describe("repriceOnDone", () => {
	test("prices the reply when the rate card arrived mid-stream", async () => {
		let card: ModelCost | undefined;
		const stream = repriceOnDone(new AssistantMessageEventStream(), MODEL, undefined, () => card);
		card = PORTKEY;
		const { delivered, result } = await finish(stream, reply());
		expect(result.usage.cost.total).toBeCloseTo(3);
		expect(delivered).toBe(result);
	});

	test("keeps omp's cost when the rate card is still missing at the end", async () => {
		const stream = repriceOnDone(new AssistantMessageEventStream(), MODEL, undefined, () => undefined);
		const { delivered, result } = await finish(stream, reply());
		expect(result.usage.cost.total).toBe(0);
		expect(delivered?.usage.cost.total).toBe(0);
	});

	test("leaves a request priced at its start untouched", async () => {
		const source = new AssistantMessageEventStream();
		const push = source.push;
		const stream = repriceOnDone(source, MODEL, PORTKEY, () => ({ ...PORTKEY, input: 100 }));
		expect(stream).toBe(source);
		expect(stream.push).toBe(push);
		const { result } = await finish(stream, reply());
		expect(result.usage.cost.total).toBe(0);
	});
});
