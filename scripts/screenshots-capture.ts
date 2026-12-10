#!/usr/bin/env bun
// The capture half of `scripts/screenshots.ts`, which runs it as a child process with an environment built from
// scratch: HOME and omp's agent directory (`PI_CODING_AGENT_DIR`) are a temporary directory, so nothing here reads your
// omp config, credentials, caches or logs. Run on its own it refuses to start.
//
// It starts a stub Portkey gateway on 127.0.0.1, writes a models.yml that routes the `portkey-team` provider through
// it, seeds the extension's pricing cache from test/fixtures (so nothing downloads prices), then drives real omp 19:
// two agent sessions answer the same prompt through the gateway, one without the extension and one with it loaded
// from src/extension.ts, and a third prompt goes to a self-hosted slug. It renders omp's own model switcher and status
// bar from those sessions with omp's `dark` theme and prints the ANSI rows, the log lines and the numbers as JSON.
import * as fs from "node:fs";
import * as path from "node:path";
import type { Api, AssistantMessage, Model } from "@oh-my-pi/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	discoverAuthStorage,
	ModelRegistry,
	SessionManager,
} from "@oh-my-pi/pi-coding-agent";
import { SessionStatusLine } from "@oh-my-pi/pi-coding-agent/modes/interactive/status-line";
import { initializeExtensions } from "@oh-my-pi/pi-coding-agent/modes/runtime-init";
import { STATUS_LINE_PRESETS } from "@oh-my-pi/pi-coding-agent/modes/view-model/status-line/presets";
import type * as PickerModule from "@oh-my-pi/pi-coding-agent/ui/overlays/pickers/model-picker";
import { printRows } from "@oh-my-pi/pi-coding-agent/ui/print-rows";
import type { StatusFacts } from "@oh-my-pi/pi-coding-agent/ui/status/facts";
import type * as StatusLineModule from "@oh-my-pi/pi-coding-agent/ui/status/status-line";
import { initTheme } from "@oh-my-pi/pi-coding-agent/ui/theme/service";
import { flush as flushLog } from "@oh-my-pi/pi-utils/logger";

/** What the parent reads from stdout. */
export interface Capture {
	/** The model switcher of the session with the extension and its status bar under it, ANSI rows 92 wide. */
	picker: string[];
	heroBar: string[];
	/** The status bar after the same request, without and with the extension, ANSI rows {@link barColumns} wide. */
	barColumns: number;
	barWithout: string[];
	barWith: string[];
	/** Recorded cost of that request (USD), without and with the extension. */
	costWithout: number;
	costWith: number;
	/** The request's token counts as omp recorded them. */
	tokens: { input: number; output: number; cacheRead: number };
	/** `.message` of every `portkey-integration:` line in omp's log, in order. */
	warnings: string[];
}

const PICKER_COLUMNS = 92;
/** Wide enough that neither bar shortens its path. */
const BAR_COLUMNS = 72;
const PROVIDER = "portkey-team";
/** The model both sessions answer the prompt with. */
const PROMPT_MODEL = "@openai-team/gpt-4o";
/** A slug the stub gateway serves as a self-hosted OpenAI-compatible host (its models carry no `owned_by`). */
const SELF_HOSTED_MODEL = "@vllm-team/llama-3.3-70b";
/** A model the slug routes to but Portkey's openai.json does not list. */
const UNLISTED_MODEL = "@openai-team/gpt-4.5-preview";
const PROMPT = "Add a /users route and commit it";
/** The usage the stub gateway reports for every request. */
const USAGE = { prompt_tokens: 48_200, completion_tokens: 1_850, prompt_tokens_details: { cached_tokens: 40_960 } };

const agentDir = process.env.PI_CODING_AGENT_DIR;
const home = process.env.HOME;
if (!agentDir || !home || process.argv[2] !== "--child") {
	console.error("scripts/screenshots-capture.ts is run by scripts/screenshots.ts (`bun run screenshots`)");
	process.exit(2);
}
const repo = path.resolve(import.meta.dir, "..");
/** The session's working directory, which the parent creates and starts this process in. */
const project = process.cwd();

// ---------------------------------------------------------------------------------------------- stub gateway

/** Portkey's answers for each gateway slug: the provider type it reports, and whether its model rows carry `owned_by`. */
const SLUGS: Record<string, { provider?: string; owned: boolean }> = {
	"@openai-team": { provider: "openai", owned: true },
	"@anthropic-team": { provider: "anthropic", owned: true },
	"@bedrock-team": { provider: "bedrock", owned: true },
	"@gemini-team": { provider: "google", owned: true },
	"@vllm-team": { owned: false },
};

/** Stand-in for a Portkey gateway: `GET /v1/models` per slug, and a fixed streamed reply with fixed usage. */
const gateway = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch(request) {
		const url = new URL(request.url);
		const slug = request.headers.get("x-portkey-provider") ?? "";
		const answer = SLUGS[slug];
		if (request.method === "GET" && url.pathname === "/v1/models") {
			if (!answer) return new Response("unknown slug", { status: 404 });
			const row = { id: "model", object: "model", ...(answer.owned ? { owned_by: answer.provider } : {}) };
			const headers = answer.provider ? { "x-portkey-provider": answer.provider } : undefined;
			return Response.json({ object: "list", data: [row] }, { headers });
		}
		const chunk = (body: object) =>
			`data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 0, ...body })}\n\n`;
		const stream = [
			chunk({
				choices: [
					{ index: 0, delta: { role: "assistant", content: "Added src/routes/users.ts." }, finish_reason: null },
				],
			}),
			chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
			chunk({ choices: [], usage: USAGE }),
			"data: [DONE]\n\n",
		].join("");
		// Self-hosted OpenAI-compatible slugs answer `openai` too, which is why the extension ignores it for them.
		return new Response(stream, { headers: { "content-type": "text/event-stream", "x-portkey-provider": "openai" } });
	},
});

// ---------------------------------------------------------------------------------------------- fixture

const models = [
	{ id: "@anthropic-team/claude-opus-4-1", name: "Claude Opus 4.1", contextWindow: 200_000, maxTokens: 32_000 },
	{
		id: "@bedrock-team/us.anthropic.claude-sonnet-5-5",
		name: "Claude Sonnet 5.5",
		contextWindow: 200_000,
		maxTokens: 64_000,
	},
	{
		id: "@gemini-team/deep-research-pro-preview-12-2025",
		name: "Deep Research Pro",
		contextWindow: 1_048_576,
		maxTokens: 65_536,
	},
	{ id: PROMPT_MODEL, name: "GPT-4o", contextWindow: 128_000, maxTokens: 16_384 },
	{ id: UNLISTED_MODEL, name: "GPT-4.5 Preview", contextWindow: 128_000, maxTokens: 16_384 },
	{ id: "@openai-team/gpt-5.4-nano", name: "GPT-5.4 nano", contextWindow: 400_000, maxTokens: 128_000 },
	{ id: SELF_HOSTED_MODEL, name: "Llama 3.3 70B", contextWindow: 128_000, maxTokens: 8_192 },
];
fs.writeFileSync(
	path.join(agentDir, "models.yml"),
	`${[
		"providers:",
		`  ${PROVIDER}:`,
		`    baseUrl: http://127.0.0.1:${gateway.port}/v1`,
		"    api: openai-completions",
		"    apiKey: pk-example",
		"    headers:",
		"      x-portkey-api-key: pk-example",
		"    models:",
		...models.map(model => `      - ${JSON.stringify(model)}`),
	].join("\n")}\n`,
);
// The pricing cache as a first download would leave it: fresh, so nothing is fetched from configs.portkey.ai.
const pricingDir = path.join(agentDir, "portkey-integration", "pricing");
fs.mkdirSync(pricingDir, { recursive: true });
for (const provider of ["anthropic", "bedrock", "google", "openai"]) {
	const data: unknown = JSON.parse(fs.readFileSync(path.join(repo, "test", "fixtures", `${provider}.json`), "utf8"));
	fs.writeFileSync(path.join(pricingDir, `${provider}.json`), JSON.stringify({ fetchedAt: Date.now(), data }));
}

// ---------------------------------------------------------------------------------------------- omp

initTheme({
	dark: "dark",
	symbolPreset: "unicode",
	capabilities: {
		truecolor: true,
		colors: 16_777_216,
		dark: true,
		emoji: { vs16Wide: false, bareFits: false },
		styledUnderlines: false,
		italics: true,
	},
});

// omp's `./*` package export maps to `src/*.ts`, and the picker and status bar are `.tsx` modules, so no package
// specifier reaches them at runtime; load them by path next to a module that is exported.
const uiDir = path.dirname(
	path.dirname(Bun.fileURLToPath(import.meta.resolve("@oh-my-pi/pi-coding-agent/ui/print-rows"))),
);
const { ModelPicker }: typeof PickerModule = await import(path.join(uiDir, "ui/overlays/pickers/model-picker.tsx"));
const { StatusLine }: typeof StatusLineModule = await import(path.join(uiDir, "ui/status/status-line.tsx"));

async function startSession(extension: boolean): Promise<{ session: AgentSession; registry: ModelRegistry }> {
	const registry = new ModelRegistry(await discoverAuthStorage());
	await registry.refresh("offline");
	const model = registry.find(PROVIDER, PROMPT_MODEL);
	if (!model) throw new Error(`models.yml did not load ${PROVIDER}/${PROMPT_MODEL}`);
	const { session } = await createAgentSession({
		cwd: project,
		agentDir,
		modelRegistry: registry,
		model,
		sessionManager: SessionManager.inMemory(project),
		additionalExtensionPaths: extension ? [path.join(repo, "src", "extension.ts")] : [],
		disableExtensionDiscovery: true,
		toolNames: [],
		skills: [],
		contextFiles: [],
		slashCommands: [],
		enableMCP: false,
		enableLsp: false,
	});
	// What `omp -p` does next: bind the extension runner and emit `session_start`.
	await initializeExtensions(session, {
		reportSendError: (_action, error) => {
			throw error;
		},
		reportRuntimeError: error => {
			throw new Error(`${error.extensionPath}: ${error.error}`);
		},
	});
	return { session, registry };
}

function lastReply(session: AgentSession): AssistantMessage {
	const reply = session.messages.findLast(message => message.role === "assistant");
	if (reply?.role !== "assistant") throw new Error("the session recorded no reply");
	if (reply.stopReason !== "stop") throw new Error(`the reply failed: ${reply.errorMessage ?? reply.stopReason}`);
	return reply;
}

/** omp's status bar for `session` in the default preset, on a fixed clock and a machine-neutral working directory. */
function statusBar(session: AgentSession, width: number): string[] {
	const model = new SessionStatusLine(session);
	const facts: StatusFacts = { ...model.facts(), now: 0, sessionName: undefined };
	model.dispose();
	const settings = { ...STATUS_LINE_PRESETS.default, preset: "default" as const };
	return printRows(
		() =>
			StatusLine({
				settings: () => settings,
				facts: () => facts,
				placement: () => ({ bar: "full", gap: false, autocomplete: false }),
			}),
		width,
		{ now: 0 },
	);
}

/** omp's model switcher (Alt+P or `/switch`) over `registry`'s `portkey-team` rows, as the provider scope shows them. */
function picker(session: AgentSession, registry: ModelRegistry): string[] {
	const scoped = (rows: Model<Api>[]) => rows.filter(row => row.provider === PROVIDER);
	const view = {
		getError: () => registry.getError(),
		getAvailable: (kind?: Parameters<ModelRegistry["getAvailable"]>[0]) => scoped(registry.getAvailable(kind)),
		getAll: (kind?: Parameters<ModelRegistry["getAll"]>[0]) => scoped(registry.getAll(kind)),
		refreshIfStale: async () => false,
	};
	const source = {
		revision: 0,
		defaultThinkingLevel: "off",
		modelProviderOrder: [],
		knownRoleIds: [],
		mruOrder: [],
		modelPerf: new Map(),
		getModelRole: () => undefined,
		getRoleInfo: (role: string) => ({ name: role, section: "chat" as const, accepts: () => true }),
		defaultRoleChain: () => [],
		resolveRoleValue: () => ({ model: undefined, explicitThinkingLevel: false }),
	};
	const current = session.model;
	return printRows(
		() =>
			ModelPicker({
				source,
				registry: view,
				scopedModels: [],
				callbacks: { onPick: () => {}, onCancel: () => {} },
				options: current ? { currentSelector: `${current.provider}/${current.id}` } : {},
			}),
		PICKER_COLUMNS,
		{ now: 0 },
	);
}

function logWarnings(): string[] {
	flushLog();
	const logs = path.join(home as string, ".omp", "logs");
	const lines = fs
		.readdirSync(logs)
		.sort()
		.flatMap(file => fs.readFileSync(path.join(logs, file), "utf8").split("\n"));
	return lines.flatMap(line => {
		if (!line.trim()) return [];
		const record: unknown = JSON.parse(line);
		const message = record && typeof record === "object" && "message" in record ? record.message : undefined;
		return typeof message === "string" && message.startsWith("portkey-integration:") ? [message] : [];
	});
}

try {
	const without = await startSession(false);
	await without.session.prompt(PROMPT);
	const plain = lastReply(without.session);
	const barWithout = statusBar(without.session, BAR_COLUMNS);
	await without.session.dispose();

	const priced = await startSession(true);
	await priced.session.prompt(PROMPT);
	const reply = lastReply(priced.session);
	const barWith = statusBar(priced.session, BAR_COLUMNS);
	const heroBar = statusBar(priced.session, PICKER_COLUMNS);
	for (const id of [SELF_HOSTED_MODEL, UNLISTED_MODEL]) {
		const model = priced.registry.find(PROVIDER, id);
		if (!model) throw new Error(`models.yml did not load ${PROVIDER}/${id}`);
		await priced.session.setModelTemporary(model);
		await priced.session.prompt(PROMPT);
		lastReply(priced.session);
	}
	const gpt4o = priced.registry.find(PROVIDER, PROMPT_MODEL);
	if (gpt4o) await priced.session.setModelTemporary(gpt4o);
	const pickerRows = picker(priced.session, priced.registry);
	await priced.session.dispose();

	const capture: Capture = {
		picker: pickerRows,
		heroBar,
		barColumns: BAR_COLUMNS,
		barWithout,
		barWith,
		costWithout: plain.usage.cost.total,
		costWith: reply.usage.cost.total,
		tokens: { input: reply.usage.input, output: reply.usage.output, cacheRead: reply.usage.cacheRead },
		warnings: logWarnings(),
	};
	process.stdout.write(JSON.stringify(capture));
} finally {
	gateway.stop(true);
}
process.exit(0);
