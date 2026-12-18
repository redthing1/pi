import { anthropicMessagesApi } from "../api/anthropic-messages.lazy.ts";
import { openAICompletionsApi } from "../api/openai-completions.lazy.ts";
import { openrouterChatImagesApi } from "../api/openrouter-chat-images.lazy.ts";
import { openrouterImagesApi } from "../api/openrouter-images.lazy.ts";
import { typesafeSystemOneApi } from "../api/typesafe-system-one.lazy.ts";
import { envApiKeyAuth, lazyOAuth } from "../auth/helpers.ts";
import { loadOpenRouterOAuth } from "../auth/oauth/load.ts";
import { createProvider, type Provider } from "../models.ts";
import type { Model } from "../types.ts";
import { isModelType } from "../utils/model-operations.ts";
import { OPENROUTER_CLASSIFIER_MODELS, OPENROUTER_IMAGE_MODELS, OPENROUTER_MODELS } from "./openrouter.models.ts";
import { OPENROUTER_BASE_URL, personalizeOpenRouterCatalog } from "./openrouter-user-models.ts";

export { personalizeOpenRouterCatalog };

export function openrouterProvider(): Provider<"anthropic-messages" | "openai-completions"> {
	const provider = createProvider<"anthropic-messages" | "openai-completions">({
		id: "openrouter",
		name: "OpenRouter",
		baseUrl: OPENROUTER_BASE_URL,
		auth: {
			apiKey: envApiKeyAuth("OpenRouter API key", ["OPENROUTER_API_KEY"]),
			oauth: lazyOAuth({
				name: "OpenRouter OAuth",
				loginLabel: "Sign in with OpenRouter",
				load: loadOpenRouterOAuth,
			}),
		},
		models: [
			...Object.values(OPENROUTER_MODELS),
			...Object.values(OPENROUTER_IMAGE_MODELS),
			...Object.values(OPENROUTER_CLASSIFIER_MODELS),
		],
		api: {
			"anthropic-messages": anthropicMessagesApi(),
			"openai-completions": openAICompletionsApi(),
		},
		images: {
			"openrouter-chat-images": openrouterChatImagesApi(),
			"openrouter-images": openrouterImagesApi(),
		},
		// OpenRouter serves TypeSafe's System One protocol at /api/v1/systemone.
		classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
	});
	const baseline = provider.getAllModels?.() ?? provider.getModels();
	let personalized: typeof baseline | undefined;
	const getAllModels = () => personalized ?? baseline;
	return {
		...provider,
		getAllModels,
		getModels: () =>
			getAllModels().filter((model): model is Model<"anthropic-messages" | "openai-completions"> =>
				isModelType(model, "chat"),
			),
		refreshModels: async (context) => {
			if (context.stored) {
				const restored = context.stored.models.filter(
					(model): model is (typeof baseline)[number] =>
						model.provider === provider.id &&
						(!isModelType(model, "chat") ||
							model.api === "anthropic-messages" ||
							model.api === "openai-completions"),
				);
				if (
					!(await context.publish({
						update: () => {
							personalized = restored;
						},
					}))
				)
					return;
			}
			if (!context.allowNetwork || context.signal.aborted) return;
			const models = await personalizeOpenRouterCatalog(baseline, context);
			if (context.signal.aborted) return;
			await context.publish({
				persist: { models, checkedAt: Date.now() },
				update: () => {
					personalized = models;
				},
			});
		},
	};
}
