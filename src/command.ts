/**
 * `/portkey`: the settings panel over the settings file (`config.ts`). Each change is saved to the file at once and
 * applied to the running session as a restart would apply it. Without a TUI the command reports the settings as text.
 */
import * as os from "node:os";
import type { ExtensionCommandContext } from "@oh-my-pi/pi-coding-agent";
import {
	type LoadedSettings,
	loadSettings,
	type PortkeySettings,
	parseProviderList,
	parseSlugItems,
	SETTING_KEYS,
	type SettingKey,
	saveSetting,
	slugItem,
} from "./config";
import {
	formatValue,
	openSettingsPanel,
	type PanelSetting,
	type SettingsModel,
	type SettingValue,
} from "./settings-panel";

export const COMMAND_NAME = "portkey";
export const COMMAND_DESCRIPTION =
	"Portkey pricing settings: providers to include or exclude, and the Portkey provider that prices each gateway slug";

const HELP: Readonly<Record<SettingKey, { summary: string; accepts: string; addLabel: string }>> = {
	includeProviders: {
		summary: "omp providers to price even without an x-portkey-* header or @slug/ model ids.",
		accepts: "omp provider names",
		addLabel: "add a provider…",
	},
	excludeProviders: {
		summary: "omp providers never to hook or price; this wins over every other setting.",
		accepts: "omp provider names",
		addLabel: "add a provider…",
	},
	slugProviders: {
		summary:
			"The Portkey provider that prices each gateway slug; it overrides the gateway probe and the slug's name, and is the only way to price a self-hosted slug.",
		accepts: "@slug=provider, such as @self-hosted-team=openai",
		addLabel: "add @slug=provider…",
	},
};

const isSettingKey = (key: string): key is SettingKey => (SETTING_KEYS as readonly string[]).includes(key);

/** A setting as list rows: provider names, or `@slug=provider` lines. */
export function settingItems(settings: PortkeySettings, key: SettingKey): string[] {
	return key === "slugProviders"
		? Object.entries(settings.slugProviders).map(([slug, provider]) => slugItem(slug, provider))
		: [...settings[key]];
}

/** The path as people read it, with the home directory as `~`. */
export function displayPath(file: string, home = os.homedir()): string {
	return home && file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
}

export interface SettingsModelOptions {
	/** The settings file. */
	file: string;
	/** Apply what the file now holds to the running session. */
	apply(loaded: LoadedSettings): Promise<void>;
}

/** The settings for the panel: read from the file, saved to it, and applied after every change. */
export function settingsModel(options: SettingsModelOptions): SettingsModel {
	const keyOf = (key: string): SettingKey => {
		if (!isSettingKey(key)) throw new Error(`unknown setting ${key}`);
		return key;
	};
	const save = async (
		key: SettingKey,
		value: readonly string[] | Readonly<Record<string, string>>,
		verb: string,
	): Promise<string> => {
		const loaded = saveSetting(options.file, key, value);
		await options.apply(loaded);
		return `${key} ${verb} ${formatValue(settingItems(loaded.settings, key))}`;
	};
	return {
		title: "Portkey settings",
		file: displayPath(options.file),
		settings: () => {
			const { settings } = loadSettings(options.file);
			return SETTING_KEYS.map(
				(key): PanelSetting => ({
					key,
					kind: "list",
					value: settingItems(settings, key),
					fallback: [],
					...HELP[key],
				}),
			);
		},
		set(key: string, value: SettingValue) {
			const name = keyOf(key);
			if (!Array.isArray(value)) throw new Error(`${name} takes a list`);
			const items = value as readonly string[];
			return save(name, name === "slugProviders" ? parseSlugItems(items) : parseProviderList(name, items), "set to");
		},
		reset(key: string) {
			const name = keyOf(key);
			return save(name, name === "slugProviders" ? {} : [], "reset to");
		},
	};
}

/** The settings as text, for hosts without a TUI. */
export function settingsText(file: string): string {
	const { settings, problems } = loadSettings(file);
	const width = Math.max(...SETTING_KEYS.map(key => key.length));
	return [
		`Portkey settings (${displayPath(file)}):`,
		...SETTING_KEYS.map(key => `  ${key.padEnd(width)}  ${formatValue(settingItems(settings, key))}`),
		...problems.map(problem => `  ignored: ${problem}`),
		"Edit the file to change them (read when omp starts), or run /portkey in omp's terminal UI for a settings panel.",
	].join("\n");
}

export interface PortkeyCommandOptions extends Pick<SettingsModelOptions, "file"> {
	/** Apply the file's settings to the running session the command was run in. */
	apply(loaded: LoadedSettings, ctx: ExtensionCommandContext): Promise<void>;
	/** Show a report of several lines. */
	report(text: string): void;
}

/** The `/portkey` handler: the settings panel, or the settings as text where omp has no TUI. */
export function portkeyCommand(options: PortkeyCommandOptions) {
	return async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
		if (args.trim() !== "") {
			ctx.ui.notify(`/${COMMAND_NAME} takes no arguments: it opens the Portkey settings panel`, "warning");
			return;
		}
		const model = settingsModel({ file: options.file, apply: loaded => options.apply(loaded, ctx) });
		if (await openSettingsPanel(ctx, model)) return;
		options.report(settingsText(options.file));
	};
}
