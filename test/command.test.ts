/**
 * `/portkey` and the settings it hands the shared panel (src/settings-panel.ts), against a settings file in a temporary
 * directory. The panel is painted by pi-tui's test terminal, as its own tests do.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import type { UiNode } from "@oh-my-pi/pi-tui";
import { createTestTerminal } from "@oh-my-pi/pi-tui/testing/terminal";
import { loadThemeSync } from "@oh-my-pi/pi-tui/theme/loader";
import { currentTheme, setCurrentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import { displayPath, portkeyCommand, settingsModel, settingsText } from "../src/command";
import type { LoadedSettings } from "../src/config";

const original = currentTheme();
let dir: string;
let file: string;

beforeEach(() => {
	setCurrentTheme(loadThemeSync("dark", { symbolPreset: "unicode" }));
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "portkey-command-"));
	file = path.join(dir, "portkey-integration.json");
});

afterEach(() => {
	setCurrentTheme(original);
	fs.rmSync(dir, { recursive: true, force: true });
});

const saved = () => JSON.parse(fs.readFileSync(file, "utf8"));
/** Async changes settle on the next microtasks. */
const settle = () => Bun.sleep(1);

describe("settingsModel", () => {
	test("shows the three settings as lists, slugProviders as @slug=provider items", () => {
		fs.writeFileSync(file, JSON.stringify({ excludeProviders: ["scratch"], slugProviders: { team: "OpenAI" } }));
		const model = settingsModel({ file, apply: async () => {} });
		expect(model.title).toBe("Portkey settings");
		expect(model.settings().map(({ key, kind, value, fallback }) => ({ key, kind, value, fallback }))).toEqual([
			{ key: "includeProviders", kind: "list", value: [], fallback: [] },
			{ key: "excludeProviders", kind: "list", value: ["scratch"], fallback: [] },
			{ key: "slugProviders", kind: "list", value: ["@team=openai"], fallback: [] },
		]);
	});

	test("set saves the file and applies what it now holds; reset removes the key", async () => {
		const applied: LoadedSettings[] = [];
		const model = settingsModel({
			file,
			apply: async loaded => {
				applied.push(loaded);
			},
		});
		expect(await model.set("slugProviders", ["self-hosted-team=OpenAI", "@vllm=openai"])).toBe(
			"slugProviders set to @self-hosted-team=openai, @vllm=openai",
		);
		expect(saved()).toEqual({ slugProviders: { "@self-hosted-team": "openai", "@vllm": "openai" } });
		expect(await model.set("includeProviders", ["my-gateway"])).toBe("includeProviders set to my-gateway");
		expect(applied.at(-1)?.settings).toEqual({
			includeProviders: ["my-gateway"],
			excludeProviders: [],
			slugProviders: { "@self-hosted-team": "openai", "@vllm": "openai" },
		});
		expect(await model.reset("slugProviders")).toBe("slugProviders reset to (none)");
		expect(saved()).toEqual({ includeProviders: ["my-gateway"] });
		expect(applied).toHaveLength(3);
	});

	test("a malformed item or unknown key is rejected before anything is saved or applied", () => {
		const applied: LoadedSettings[] = [];
		const model = settingsModel({
			file,
			apply: async loaded => {
				applied.push(loaded);
			},
		});
		expect(() => model.set("slugProviders", ["openai"])).toThrow('"openai" is not @slug=provider');
		expect(() => model.set("includeProviders", ["gw", "gw"])).toThrow("gw is in includeProviders twice");
		expect(() => model.set("includeProviders", "gw")).toThrow("includeProviders takes a list");
		expect(() => model.set("colour", ["red"])).toThrow("unknown setting colour");
		expect(fs.existsSync(file)).toBe(false);
		expect(applied).toEqual([]);
	});
});

test("settingsText lists the settings, the file and what the file got wrong", () => {
	fs.writeFileSync(file, JSON.stringify({ includeProviders: ["gw"], slugProviders: { "@team": "openai" }, x: 1 }));
	const text = settingsText(file);
	expect(text).toContain(`Portkey settings (${displayPath(file)}):`);
	expect(text).toMatch(/includeProviders\s+gw\n/);
	expect(text).toMatch(/excludeProviders\s+\(none\)\n/);
	expect(text).toMatch(/slugProviders\s+@team=openai\n/);
	expect(text).toContain('ignored: unknown setting "x"');
	expect(displayPath("/home/me/.omp/agent/x.json", "/home/me")).toBe("~/.omp/agent/x.json");
});

describe("/portkey", () => {
	/** A command context whose `ui.custom` paints the panel in pi-tui's test terminal, or one without a TUI. */
	function fakeContext(ui: "panel" | "none" | "no-overlays") {
		const notes: string[] = [];
		const reports: string[] = [];
		const applied: LoadedSettings[] = [];
		let panel: { press(key: string): void; type(text: string): void; screen(): string } | undefined;
		let overlay: unknown;
		const ctx = {
			hasUI: ui !== "none",
			modelRegistry: {},
			ui: {
				notify: (message: string) => notes.push(message),
				custom: (
					factory: (tui: unknown, theme: unknown, keybindings: unknown, done: () => void) => unknown,
					options: { overlay?: boolean },
				) => {
					overlay = options?.overlay;
					if (ui === "no-overlays") return Promise.reject(new Error("no overlays here"));
					return new Promise<void>(resolve => {
						const size = { columns: 100, rows: 30 };
						const node = factory({ size: () => size }, currentTheme(), undefined, resolve) as UiNode;
						const term = createTestTerminal(() => ({ dock: node }), { ...size, theme: currentTheme() });
						term.focus(node);
						panel = {
							press: key => term.press(key),
							type: text => term.type(text),
							screen: () => {
								term.render();
								return term.screen().join("\n").replaceAll("\u00a0", " ");
							},
						};
					});
				},
			},
		} as unknown as ExtensionCommandContext;
		const command = portkeyCommand({
			file,
			apply: async (loaded, from) => {
				expect(from).toBe(ctx);
				applied.push(loaded);
			},
			report: text => reports.push(text),
		});
		return { ctx, command, notes, reports, applied, panel: () => panel!, overlay: () => overlay };
	}

	test("opens the settings panel as an overlay; a provider added there is saved and applied", async () => {
		const run = fakeContext("panel");
		const done = run.command("", run.ctx);
		await settle();
		expect(run.overlay()).toBe(true);
		const panel = run.panel();
		let screen = panel.screen();
		expect(screen).toContain("Portkey settings");
		for (const key of ["includeProviders", "excludeProviders", "slugProviders"]) expect(screen).toContain(key);
		expect(screen).toContain("omp providers to price even without");

		panel.press("enter");
		expect(panel.screen()).toContain("add a provider…");
		panel.press("enter");
		panel.type("my-gateway");
		panel.press("enter");
		await settle();
		expect(saved()).toEqual({ includeProviders: ["my-gateway"] });
		expect(run.applied.at(-1)?.settings.includeProviders).toEqual(["my-gateway"]);
		panel.press("escape");

		panel.press("end");
		panel.press("enter");
		panel.press("enter");
		panel.type("vllm");
		panel.press("enter");
		await settle();
		expect(panel.screen()).toContain('"vllm" is not @slug=provider');
		panel.type("=OpenAI");
		panel.press("enter");
		await settle();
		screen = panel.screen();
		expect(screen).toContain("@vllm=openai");
		expect(saved()).toEqual({ includeProviders: ["my-gateway"], slugProviders: { "@vllm": "openai" } });

		panel.press("escape");
		panel.press("escape");
		await done;
		expect(run.reports).toEqual([]);
		expect(run.applied).toHaveLength(2);
	});

	test("without a TUI, or where omp has no overlays, reports the settings and the file as text", async () => {
		fs.writeFileSync(file, JSON.stringify({ excludeProviders: ["scratch"] }));
		for (const ui of ["none", "no-overlays"] as const) {
			const run = fakeContext(ui);
			await run.command("", run.ctx);
			expect(run.reports).toHaveLength(1);
			expect(run.reports[0]).toContain(displayPath(file));
			expect(run.reports[0]).toMatch(/excludeProviders\s+scratch/);
		}
	});

	test("takes no arguments", async () => {
		const run = fakeContext("panel");
		await run.command("set includeProviders gw", run.ctx);
		expect(run.notes).toEqual(["/portkey takes no arguments: it opens the Portkey settings panel"]);
		expect(run.overlay()).toBeUndefined();
	});
});
