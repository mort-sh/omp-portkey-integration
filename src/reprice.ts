/**
 * Price a request whose Portkey rate card was not cached when it started.
 *
 * The provider adapter prices the reply from `model.cost` when the stream ends, so a request sent
 * before its pricing file arrived would be recorded at omp's cost (usually $0) forever. When the
 * rate card has arrived by the time the reply completes, the `done` message is repriced in place
 * before anyone sees it, so the event, `result()` and the recorded message all carry the price.
 */
import type { Api, AssistantMessageEvent, AssistantMessageEventStream, Model, ModelCost } from "@oh-my-pi/pi-ai";
import { calculateCost } from "@oh-my-pi/pi-catalog";

/**
 * When the request started without a rate card (`costAtStart` undefined), reprice `stream`'s
 * completed reply with `costAtEnd()` if it yields one by then. The same stream object is returned;
 * only its terminal `done` push is intercepted, and a priced request's stream is not touched.
 */
export function repriceOnDone(
	stream: AssistantMessageEventStream,
	model: Model<Api>,
	costAtStart: ModelCost | undefined,
	costAtEnd: () => ModelCost | undefined,
): AssistantMessageEventStream {
	if (costAtStart) return stream;
	const push = stream.push.bind(stream);
	stream.push = (event: AssistantMessageEvent) => {
		if (event.type === "done") {
			const cost = costAtEnd();
			if (cost) calculateCost({ ...model, cost }, event.message.usage, event.message.timestamp);
		}
		push(event);
	};
	return stream;
}
