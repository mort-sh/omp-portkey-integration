/**
 * Hand a request to omp's built-in adapter for the model's api, exactly as `pi-ai`'s
 * `stream()` dispatch does for these apis when no provider hook is installed.
 *
 * A provider `stream` hook owns every request to its provider, so the hook cannot fall back
 * to the default dispatch; it calls the adapter itself. Only the apis below are supported,
 * and providers whose chat models use any other api are never hooked.
 */
import type { Api, AssistantMessageEventStream, Context, Model, StreamOptions } from "@oh-my-pi/pi-ai";
import { type AnthropicOptions, streamAnthropic } from "@oh-my-pi/pi-ai/providers/anthropic";
import { streamOpenAICompletions } from "@oh-my-pi/pi-ai/providers/openai-completions";
import { streamOpenAIResponses } from "@oh-my-pi/pi-ai/providers/openai-responses";

export function delegateStream(
	model: Model<Api>,
	context: Context,
	options: StreamOptions,
): AssistantMessageEventStream {
	switch (model.api) {
		case "openai-responses":
			return streamOpenAIResponses(model as Model<"openai-responses">, context, options);
		case "openai-completions":
			return streamOpenAICompletions(model as Model<"openai-completions">, context, options);
		case "anthropic-messages": {
			const anthropicOptions = options as AnthropicOptions;
			return streamAnthropic(model as Model<"anthropic-messages">, context, {
				...anthropicOptions,
				isOAuth: anthropicOptions.isOAuth ?? model.isOAuth,
			});
		}
		default:
			throw new Error(
				`portkey-integration: provider "${model.provider}" uses api "${model.api}", which it cannot hand back to omp; add the provider to excludeProviders`,
			);
	}
}
