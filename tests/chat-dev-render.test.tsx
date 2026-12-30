import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { newHandoffMessage, newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { MODEL_FAILURE_MESSAGES } from "../src/core/model-failure.ts";
import { DEFAULT_THEME } from "../src/core/themes.ts";

// `next dev` server-renders every chat page with React's development build,
// which seals each useRef object (Object.seal). A property assigned to a ref
// afterwards throws "object is not extensible" and the page returns 500.
// Production builds skip the seal, so only dev broke. This renders the chat
// the same way, inside the providers app/layout.tsx and AppShell give it.
function renderChat(initialMessages: LhMessage[], initialError?: string) {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	return renderToString(
		<AppRouterContext.Provider value={router}>
		<PathnameContext.Provider value="/chat/chat_dev_render">
		<ServerEventsProvider>
			<PluginsProvider>
				<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
					<SidebarProvider>
						<ActivityProvider>
							<InteractionLayersProvider>
								<SettingsDialogProvider>
									<Chat chatId="chat_dev_render" title="Dev render" kind="teach" initialMessages={initialMessages} initialError={initialError} initialConfigured={false} />
								</SettingsDialogProvider>
							</InteractionLayersProvider>
						</ActivityProvider>
					</SidebarProvider>
				</AppearanceProvider>
			</PluginsProvider>
		</ServerEventsProvider>
		</PathnameContext.Provider>
		</AppRouterContext.Provider>,
	);
}
describe("chat server render (React development build)", () => {
	it("renders an empty teaching chat without throwing", () => {
		assert.match(renderChat([]), /Dev render/);
	});
	it("offers manual model choice for a persisted context-limit failure", () => {
		const failure: LhMessage = {
			...fauxAssistantMessage("", { stopReason: "error", errorMessage: MODEL_FAILURE_MESSAGES.too_large }),
			id: "handoff-overflow", provider: "custom", api: "openai-completions",
		};
		const html = renderChat([newUserMessage("hi"), newHandoffMessage("chat_dev_render"), failure]);
		assert.match(html, /选择更长上下文的模型/);
		assert.match(html, /data-testid="retry-failed-turn"/);
	});
	it("sanitizes a legacy context-limit error but not unrelated or stale failures", () => {
		const raw = '400: {"code":400,"type":"exceed_context_size_error","n_prompt_tokens":16708,"n_ctx":16384}';
		const makeFailure = (errorMessage: string): LhMessage => ({
			...fauxAssistantMessage("", { stopReason: "error", errorMessage }),
			id: "handoff-error", provider: "custom", api: "openai-completions",
		});
		const prefix = [newUserMessage("hi"), newHandoffMessage("chat_dev_render")];
		const legacy = renderChat([...prefix, makeFailure(raw)]);
		assert.match(legacy, /选择更长上下文的模型/);
		assert.doesNotMatch(legacy, /exceed_context_size_error/);
		const unrelated = renderChat([...prefix, makeFailure(MODEL_FAILURE_MESSAGES.rate_limit)]);
		assert.doesNotMatch(unrelated, /选择更长上下文的模型/);
		assert.match(unrelated, /data-testid="retry-failed-turn"/);
		const stale = renderChat([...prefix, makeFailure(raw)], MODEL_FAILURE_MESSAGES.network);
		assert.doesNotMatch(stale, /选择更长上下文的模型/);
	});
});
