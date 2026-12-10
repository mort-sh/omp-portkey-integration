#!/usr/bin/env bun
// Regenerates the README pictures in docs/images/ (`bun run screenshots`); `--check` writes nothing and fails when a
// picture on disk differs from what the code draws now.
//
// The pictures in this README are not hand-drawn: `scripts/screenshots.ts` runs real omp agent sessions, with and
// without the extension, against a stub Portkey gateway on 127.0.0.1 and the pricing files in `test/fixtures`, in a
// throwaway home directory, and converts omp's own model switcher, status bar and log lines to SVG. The script itself
// draws only the window frame, the prompt box under the status bar and the shell command line above the log messages.
// Two runs give identical files. (The README's Development section holds this paragraph word for word; the sessions
// run in `scripts/screenshots-capture.ts`.)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Capture } from "./screenshots-capture";
import {
	ansiGrid,
	check,
	emptyGrid,
	expectOnRow,
	FRAME,
	FULL_COLUMNS,
	type Grid,
	gridSvg,
	locate,
	once,
	promptBox,
	put,
	stack,
} from "./term-svg";

// ---------------------------------------------------------------------------------------------- capture

/** Runs the capture in `~/code/acme` of a throwaway home, with an environment built from scratch: no user config, keys or logs. */
function capture(): Capture {
	const root = mkdtempSync(join(tmpdir(), "portkey-shots-"));
	const home = join(root, "home");
	const agentDir = join(home, ".omp", "agent");
	const project = join(home, "code", "acme");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(project, { recursive: true });
	try {
		const proc = Bun.spawnSync([process.execPath, join(import.meta.dir, "screenshots-capture.ts"), "--child"], {
			cwd: project,
			env: {
				PATH: process.env.PATH ?? "",
				HOME: home,
				PI_CODING_AGENT_DIR: agentDir,
				TZ: "UTC",
				LANG: "C",
				LC_ALL: "C",
				TERM: "xterm-256color",
				COLORTERM: "truecolor",
			},
			stdout: "pipe",
			stderr: "pipe",
		});
		if (proc.exitCode !== 0) {
			throw new Error(`screenshots-capture.ts exited ${proc.exitCode}:\n${proc.stderr.toString()}`);
		}
		return JSON.parse(proc.stdout.toString()) as Capture;
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

// ---------------------------------------------------------------------------------------------- chrome

/** Stand-in for omp's prompt editor under the status bar. */
function prompt(cols: number): Grid {
	const g = emptyGrid(cols, 3);
	promptBox(g, 0, 0, cols, "");
	return g;
}

/** The shell command line the script draws above the log messages. */
function commandLine(command: string): Grid {
	const g = emptyGrid(FULL_COLUMNS, 2);
	put(g, 0, 0, "~/code/acme", { fg: FRAME.dim });
	put(g, 12, 0, "$", { fg: FRAME.accent });
	put(g, 14, 0, command, { fg: FRAME.text });
	return g;
}

// ---------------------------------------------------------------------------------------------- scenes

function hero(shot: Capture): Grid {
	const g = ansiGrid(shot.picker.join("\n"));
	once(g, "Switch Model");
	expectOnRow(g, "@openai-team/gpt-4o ●", "$2.5/10");
	expectOnRow(g, "@openai-team/gpt-5.4-nano", "$0.2/1.25");
	expectOnRow(g, "@anthropic-team/claude-opus-4-1", "$15/75");
	expectOnRow(g, "@bedrock-team/us.anthropic.claude-son", "$2/10");
	expectOnRow(g, "@gemini-team/deep-research-pro-previe", "$2/12");
	expectOnRow(g, "@openai-team/gpt-4.5-preview", "free");
	expectOnRow(g, "@vllm-team/llama-3.3-70b", "free");
	once(g, "$2.5/10 per M");
	const status = ansiGrid(shot.heroBar.join("\n"));
	expectOnRow(status, "GPT-4o", "$0.09");
	return stack(stack(g, status), prompt(FULL_COLUMNS));
}

function bar(shot: Capture, rows: string[], cost: string | undefined): Grid {
	const g = ansiGrid(rows.join("\n"), { cols: shot.barColumns });
	expectOnRow(g, "GPT-4o", "~/code/acme");
	if (cost) expectOnRow(g, "GPT-4o", cost);
	else check(locate(g, "$").length === 0, "the bar without the extension shows a cost");
	return stack(g, prompt(shot.barColumns));
}

function barWithout(shot: Capture): Grid {
	check(shot.costWithout === 0, `omp recorded $${shot.costWithout} without the extension`);
	return bar(shot, shot.barWithout, undefined);
}

function barWith(shot: Capture): Grid {
	// gpt-4o in test/fixtures/openai.json: $2.5 input, $1.25 cached input, $10 output per million tokens.
	const { input, cacheRead, output } = shot.tokens;
	check(
		input === 7_240 && cacheRead === 40_960 && output === 1_850,
		`unexpected usage ${JSON.stringify(shot.tokens)}`,
	);
	const expected = (input * 2.5 + cacheRead * 1.25 + output * 10) / 1e6;
	check(Math.abs(shot.costWith - expected) < 1e-9, `omp recorded $${shot.costWith}, expected $${expected}`);
	return bar(shot, shot.barWith, "$0.09");
}

const LOG_COMMAND = "jq -r .message ~/.omp/logs/omp.*.log | grep portkey-integration";

function warnings(shot: Capture): Grid {
	const g = ansiGrid(shot.warnings.join("\n"));
	once(g, "gateway slug @vllm-team is self-hosted");
	once(g, `no Portkey price for "gpt-4.5-preview" in openai.json`);
	check(shot.warnings.length === 2, `expected two warnings, got ${shot.warnings.length}`);
	return stack(commandLine(LOG_COMMAND), g);
}

const SCENES: { name: string; title: string; build: (shot: Capture) => Grid }[] = [
	{ name: "hero", title: "omp — /switch", build: hero },
	{ name: "bar-without", title: "omp — without portkey-integration", build: barWithout },
	{ name: "bar-with", title: "omp — with portkey-integration", build: barWith },
	{ name: "warnings", title: "zsh — acme", build: warnings },
];

// ---------------------------------------------------------------------------------------------- write or check

const outDir = join(import.meta.dir, "..", "docs", "images");
const checkOnly = process.argv.includes("--check");
const shot = capture();
const stale: string[] = [];
mkdirSync(outDir, { recursive: true });
for (const scene of SCENES) {
	const svg = gridSvg(scene.title, scene.build(shot));
	const file = join(outDir, `${scene.name}.svg`);
	if (checkOnly) {
		if (!existsSync(file) || readFileSync(file, "utf8") !== svg) stale.push(`docs/images/${scene.name}.svg`);
	} else {
		writeFileSync(file, svg);
		console.log(`wrote docs/images/${scene.name}.svg`);
	}
}
if (stale.length) {
	console.error(`out of date (run \`bun run screenshots\`): ${stale.join(", ")}`);
	process.exit(1);
}
