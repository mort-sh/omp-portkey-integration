import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadSettings, parseProviderList, parseSlugItems, saveSetting } from "../src/config";

let dir: string;
let file: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "portkey-config-"));
	file = path.join(dir, "agent", "portkey-integration.json");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("parseSlugItems", () => {
	test("reads @slug=provider lines as the settings file would: @ added, provider lowercased, spaces trimmed", () => {
		expect(parseSlugItems(["@self-hosted-team=openai", " team = Anthropic "])).toEqual({
			"@self-hosted-team": "openai",
			"@team": "anthropic",
		});
		expect(parseSlugItems([])).toEqual({});
	});

	test("rejects a line that is not slug=provider, a slug with spaces or /, and a slug named twice", () => {
		for (const item of [
			"openai",
			"@team",
			"=openai",
			"@=openai",
			"@team=",
			"@my team=openai",
			"@a/b=openai",
			"@a=open ai",
		]) {
			expect(() => parseSlugItems([item])).toThrow(`"${item}" is not @slug=provider`);
		}
		expect(() => parseSlugItems(["@team=openai", "team=anthropic"])).toThrow("@team is in slugProviders twice");
	});
});

describe("parseProviderList", () => {
	test("trims names and rejects empty or repeated ones", () => {
		expect(parseProviderList("includeProviders", [" my-gateway ", "other"])).toEqual(["my-gateway", "other"]);
		expect(() => parseProviderList("includeProviders", ["  "])).toThrow("includeProviders cannot hold an empty");
		expect(() => parseProviderList("excludeProviders", ["a", " a"])).toThrow("a is in excludeProviders twice");
	});
});

describe("saveSetting", () => {
	test("creates the file, tab-indented with a trailing newline, and returns what omp would load", () => {
		const loaded = saveSetting(file, "includeProviders", ["my-gateway"]);
		expect(fs.readFileSync(file, "utf8")).toBe('{\n\t"includeProviders": [\n\t\t"my-gateway"\n\t]\n}\n');
		expect(loaded.settings.includeProviders).toEqual(["my-gateway"]);
		expect(loadSettings(file)).toEqual(loaded);
		expect(fs.readdirSync(path.dirname(file))).toEqual(["portkey-integration.json"]);
	});

	test("changes only its key: other keys, unknown ones too, stay as written; an empty value removes the key", () => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const handWritten = { $note: "mine", excludeProviders: ["scratch"], slugProviders: { "@team": "openai" } };
		fs.writeFileSync(file, JSON.stringify(handWritten));
		const loaded = saveSetting(file, "slugProviders", { "@team": "anthropic", "@vllm": "openai" });
		expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
			$note: "mine",
			excludeProviders: ["scratch"],
			slugProviders: { "@team": "anthropic", "@vllm": "openai" },
		});
		expect(loaded.problems).toEqual(['unknown setting "$note"']);
		saveSetting(file, "excludeProviders", []);
		expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
			$note: "mine",
			slugProviders: { "@team": "anthropic", "@vllm": "openai" },
		});
	});

	test("leaves a file that is not a JSON object alone", () => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		for (const text of ["{ not json", "[1, 2]"]) {
			fs.writeFileSync(file, text);
			expect(() => saveSetting(file, "includeProviders", ["gw"])).toThrow("fix or remove it first");
			expect(fs.readFileSync(file, "utf8")).toBe(text);
		}
	});

	test("writes a symlinked file through to its target", () => {
		const target = path.join(dir, "dots", "portkey.json");
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(target, "{}");
		fs.symlinkSync(target, file);
		saveSetting(file, "excludeProviders", ["scratch"]);
		expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
		expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({ excludeProviders: ["scratch"] });
	});
});
