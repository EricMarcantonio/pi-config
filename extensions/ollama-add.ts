/**
 * /ollama-add — register a new Ollama model without hand-editing models.json.
 *
 * Ollama releases models constantly, and pi only sees the ones listed in
 * models.json. This command probes the daemon for real metadata
 * (POST /api/show → context window + capabilities) and merges one entry into
 * the `ollama` provider, so a new model is one command instead of a config edit.
 *
 *   /ollama-add                list pulled + cloud models that are not added yet
 *   /ollama-add <model>        add that model; open /model to use it
 *
 * Cloud costs come from https://ollama.com/pricing (standard rates, not off-peak)
 * and context windows/capabilities from POST /api/show. Only
 * providers.ollama.models is touched — every other provider and key is preserved.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

export type OllamaShowProbe = { capabilities?: string[]; model_info?: Record<string, unknown> };

export type OllamaCost = { input: number; output: number; cacheRead: number; cacheWrite: number };

export type OllamaModelEntry = {
	id: string;
	contextWindow: number;
	reasoning?: true;
	thinkingLevelMap?: Record<string, string | null>;
	input?: ("text" | "image")[];
	cost: OllamaCost;
};

/** Local models are free; used when no cloud price is published. */
export const FREE_COST: OllamaCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** Context window assumed when /api/show does not report one. */
export const FALLBACK_CONTEXT_WINDOW = 32768;

/**
 * Thinking-level mapping for models that accept a reasoning effort. Mirrors the
 * hand-written llamacpp entry already in models.json.
 */
const THINKING_LEVEL_MAP: Record<string, string | null> = {
	off: "none",
	minimal: null,
	low: "low",
	medium: "medium",
	high: "xhigh",
	xhigh: "xhigh",
	max: "xhigh",
};

/** Ollama serves cloud models as `<catalog name>:cloud`; `-cloud` is not interchangeable. */
export function cloudModelId(catalogName: string): string {
	return `${catalogName}:cloud`;
}

/** Read `model_info["<family>.context_length"]`; the family prefix varies per model. */
export function contextWindowFromProbe(probe: OllamaShowProbe): number | undefined {
	for (const [key, value] of Object.entries(probe.model_info ?? {})) {
		if (!key.endsWith(".context_length")) continue;
		if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
	}
	return undefined;
}

/** Embedding and speech models must not reach /model. Missing capabilities are trusted. */
export function isChatCapable(capabilities: string[] | undefined): boolean {
	return capabilities === undefined || capabilities.includes("completion");
}

export function buildModelEntry(
	id: string,
	probe: OllamaShowProbe,
	cost: OllamaCost = FREE_COST,
): OllamaModelEntry {
	const capabilities = probe.capabilities ?? [];
	const entry: OllamaModelEntry = {
		id,
		contextWindow: contextWindowFromProbe(probe) ?? FALLBACK_CONTEXT_WINDOW,
		cost: { ...cost },
	};
	if (capabilities.includes("vision")) entry.input = ["text", "image"];
	if (capabilities.includes("thinking")) {
		entry.reasoning = true;
		entry.thinkingLevelMap = { ...THINKING_LEVEL_MAP };
	}
	return entry;
}

/** Endpoint fields used when models.json has no `ollama` provider yet. */
export const OLLAMA_DEFAULTS = {
	api: "openai-completions",
	apiKey: "ollama",
	baseUrl: "http://127.0.0.1:11434/v1",
} as const;

type ModelsFile = {
	providers?: Record<string, { models?: OllamaModelEntry[] } & Record<string, unknown>>;
};

function parseModelsFile(contents: string): ModelsFile {
	const root = JSON.parse(contents) as unknown;
	if (typeof root !== "object" || root === null || Array.isArray(root)) {
		throw new Error("models.json does not contain a JSON object");
	}
	return root as ModelsFile;
}

/** Model ids already registered under providers.ollama; empty when the file or list is absent. */
export function readAddedIds(contents: string): string[] {
	const models = parseModelsFile(contents).providers?.ollama?.models;
	return Array.isArray(models) ? models.map((model) => model.id) : [];
}

/**
 * A name counts as added when its raw form, its cloud id, or the older `-cloud`
 * spelling is already listed — otherwise the candidate list offers a model twice.
 */
export function isAlreadyAdded(contents: string, name: string): boolean {
	const ids = readAddedIds(contents);
	return ids.includes(name) || ids.includes(cloudModelId(name)) || ids.includes(`${name}-cloud`);
}

/** Candidate names that are not in models.json yet, under any of the cloud id spellings. */
export function notYetAdded(contents: string, names: string[]): string[] {
	const ids = readAddedIds(contents);
	return names.filter(
		(name) => !ids.includes(name) && !ids.includes(cloudModelId(name)) && !ids.includes(`${name}-cloud`),
	);
}

/**
 * Merge one entry into providers.ollama.models, replacing a model with the same id.
 * Everything else in the document is left untouched; throws (before any write can
 * happen) when the contents are not a parseable object.
 */
export function mergeModel(contents: string, entry: OllamaModelEntry): string {
	const root = parseModelsFile(contents);
	root.providers ??= {};
	const ollama = (root.providers.ollama ??= { ...OLLAMA_DEFAULTS });
	ollama.models ??= [];
	const index = ollama.models.findIndex((model) => model.id === entry.id);
	if (index >= 0) ollama.models[index] = entry;
	else ollama.models.push(entry);
	return `${JSON.stringify(root, null, 2)}\n`;
}

export const PRICING_URL = "https://ollama.com/pricing";

function cellText(cell: string): string {
	return cell
		.replace(/<[^>]+>/g, "")
		.replace(/&amp;/g, "&")
		.replace(/&#36;/g, "$")
		.trim();
}

function priceValue(cell: string): number | undefined {
	const match = /^\$([0-9][0-9,]*(?:\.[0-9]+)?)$/.exec(cell);
	return match ? Number.parseFloat(match[1].replace(/,/g, "")) : undefined;
}

/**
 * Parse the "Model pricing" table on ollama.com/pricing. Off-peak rows and rows
 * without both input and output prices are skipped — standard rates only.
 */
export function parsePricing(html: string): Record<string, OllamaCost> {
	const table: Record<string, OllamaCost> = {};
	for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
		const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) => cellText(cell[1]));
		if (cells.length < 4) continue;
		const [model, inputCell, cacheCell, outputCell] = cells;
		if (!model || /\(Off-Peak\)/i.test(model)) continue;
		const input = priceValue(inputCell);
		const output = priceValue(outputCell);
		if (input === undefined || output === undefined) continue;
		table[model] = { input, output, cacheRead: priceValue(cacheCell) ?? 0, cacheWrite: 0 };
	}
	return table;
}

/**
 * Match a model id to the pricing table. Cloud ids are `<name>:cloud` (or the
 * legacy `<name>-cloud`); names with a tag fall back to their base name, so
 * `deepseek-v4.1-flash:1017-cloud` uses the published `deepseek-v4.1-flash` rate.
 */
export function costForModel(id: string, pricing: Record<string, OllamaCost>): OllamaCost | undefined {
	let name = id;
	if (name.endsWith(":cloud")) name = name.slice(0, -":cloud".length);
	else if (name.endsWith("-cloud")) name = name.slice(0, -"-cloud".length);
	const direct = pricing[name];
	if (direct) return { ...direct };
	// `deepseek-v4.1-flash:1017` uses the published `deepseek-v4.1-flash` rate.
	const base = Object.keys(pricing)
		.filter((candidate) => name.startsWith(`${candidate}:`))
		.sort((a, b) => b.length - a.length)[0];
	return base ? { ...pricing[base] } : undefined;
}

export async function fetchPricing(signal?: AbortSignal): Promise<Record<string, OllamaCost>> {
	const response = await fetch(PRICING_URL, { signal: signal ?? AbortSignal.timeout(10000) });
	if (!response.ok) throw new Error(`ollama.com/pricing returned ${response.status}`);
	return parsePricing(await response.text());
}

export const OLLAMA_BASE_URL = "http://127.0.0.1:11434";
export const CLOUD_CATALOG_URL = "https://ollama.com/api/tags";

/** A name is served locally when the daemon already has it, otherwise as a cloud id. */
export function resolveModelIdFrom(
	name: string,
	localNames: string[],
	catalogNames: string[],
): string | "unknown" {
	if (localNames.includes(name)) return name;
	const localBase = localNames.find((local) => local.split(":")[0] === name);
	if (localBase) return localBase;
	// Accept a pasted cloud id (`glm-5.3:cloud`) as well as the bare catalog name.
	const catalogName = name.endsWith(":cloud") ? name.slice(0, -":cloud".length) : name;
	if (catalogNames.includes(catalogName)) return cloudModelId(catalogName);
	return "unknown";
}

type LocalTag = { name: string; capabilities?: string[] };

export async function fetchLocalTags(signal?: AbortSignal): Promise<LocalTag[]> {
	const response = await fetch(`${OLLAMA_BASE_URL}/api/tags`, {
		signal: signal ?? AbortSignal.timeout(3000),
	});
	if (!response.ok) throw new Error(`ollama /api/tags returned ${response.status}`);
	const body = (await response.json()) as { models?: LocalTag[] };
	return body.models ?? [];
}

export async function fetchCloudCatalog(signal?: AbortSignal): Promise<string[]> {
	const response = await fetch(CLOUD_CATALOG_URL, {
		signal: signal ?? AbortSignal.timeout(10000),
	});
	if (!response.ok) throw new Error(`ollama.com catalog returned ${response.status}`);
	const body = (await response.json()) as { models?: { name?: string }[] };
	return (body.models ?? []).flatMap((model) => (model.name ? [model.name] : []));
}

export async function showModel(id: string, signal?: AbortSignal): Promise<OllamaShowProbe> {
	const response = await fetch(`${OLLAMA_BASE_URL}/api/show`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ model: id }),
		signal: signal ?? AbortSignal.timeout(30000),
	});
	if (!response.ok) {
		throw new Error(`ollama /api/show "${id}" returned ${response.status}: ${(await response.text()).slice(0, 200)}`);
	}
	return (await response.json()) as OllamaShowProbe;
}

export async function resolveModelId(name: string, signal?: AbortSignal): Promise<string | "unknown"> {
	const [local, catalog] = await Promise.all([fetchLocalTags(signal), fetchCloudCatalog(signal)]);
	return resolveModelIdFrom(
		name,
		local.map((model) => model.name),
		catalog,
	);
}

const HOME = process.env.HOME || process.env.USERPROFILE || homedir();
const CONFIG_DIR = process.env.PI_CODING_AGENT_DIR || join(HOME, ".pi", "agent");
const MODELS_PATH = join(CONFIG_DIR, "models.json");

function readModelsFile(): string {
	try {
		return readFileSync(MODELS_PATH, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "{}";
		throw error;
	}
}

function formatNames(names: string[]): string {
	const shown = names.slice(0, 12).join(", ");
	return names.length > 12 ? `${shown}, +${names.length - 12} more` : shown;
}

async function listCandidates(ctx: ExtensionCommandContext): Promise<void> {
	const existing = readModelsFile();
	const added = readAddedIds(existing);
	const [local, catalog] = await Promise.all([fetchLocalTags(), fetchCloudCatalog()]);
	const localNames = notYetAdded(
		existing,
		local.filter((model) => isChatCapable(model.capabilities)).map((model) => model.name),
	);
	const cloudNames = notYetAdded(existing, catalog);
	const parts = [`Already added ${added.length}.`];
	if (localNames.length) parts.push(`Local: ${formatNames(localNames)}`);
	if (cloudNames.length) parts.push(`Cloud: ${formatNames(cloudNames)}`);
	ctx.ui.notify(parts.join(" "), "info");
}

async function addModel(name: string, ctx: ExtensionCommandContext): Promise<void> {
	try {
		const existing = readModelsFile();
		if (isAlreadyAdded(existing, name)) {
			ctx.ui.notify(`${name} is already in models.json`, "info");
			return;
		}

		const id = await resolveModelId(name, AbortSignal.timeout(30000));
		if (id === "unknown") {
			ctx.ui.notify(`No Ollama model matches "${name}" (tried local tags and ollama.com).`, "error");
			return;
		}

		const probe = await showModel(id, AbortSignal.timeout(30000));
		if (!isChatCapable(probe.capabilities)) {
			ctx.ui.notify(`"${id}" is not a chat model (capabilities: ${(probe.capabilities ?? []).join(", ")})`, "error");
			return;
		}

		const isCloud = id.endsWith(":cloud") || id.endsWith("-cloud");
		let cost = FREE_COST;
		let priceNote = "";
		if (isCloud) {
			const published = costForModel(id, await fetchPricing(AbortSignal.timeout(10000)).catch(() => ({})));
			if (published) {
				cost = published;
				priceNote = ` — $${cost.input}/M in, $${cost.output}/M out`;
			} else {
				priceNote = " — price not published, cost reports as $0";
			}
		}

		const entry = buildModelEntry(id, probe, cost);
		writeFileSync(MODELS_PATH, mergeModel(existing, entry), "utf8");
		// No ctx.reload(): opening /model re-reads models.json, and reloading the extension
		// runtime here raises a stale-ctx error after every successful add.
		ctx.ui.notify(`Added ${id} (context ${entry.contextWindow})${priceNote} — open /model to use it`, "info");
	} catch (error) {
		ctx.ui.notify(`ollama-add failed: ${(error as Error).message}`, "error");
	}
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("ollama-add", {
		description: "Add an Ollama model to models.json (no argument lists candidates)",
		handler: async (args, ctx) => {
			const name = args.trim();
			if (!name) {
				try {
					await listCandidates(ctx);
				} catch (error) {
					ctx.ui.notify(`ollama-add failed: ${(error as Error).message}`, "error");
				}
				return;
			}
			await addModel(name, ctx);
		},
	});
}
