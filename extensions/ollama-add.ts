/**
 * /ollama-add — register a new Ollama model without hand-editing models.json.
 *
 * Ollama releases models constantly, and pi only sees the ones listed in
 * models.json. This command probes the daemon for real metadata
 * (POST /api/show → context window + capabilities) and merges one entry into
 * the `ollama` provider, so a new model is one command instead of a config edit.
 *
 *   /ollama-add                list pulled + cloud models that are not added yet
 *   /ollama-add <model>        add that model and reload pi
 *
 * Cloud models get `cost: 0` because Ollama exposes no pricing; edit models.json
 * by hand if the footer cost should be accurate. Only providers.ollama.models is
 * touched — every other provider and key in the file is preserved.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

export type OllamaShowProbe = { capabilities?: string[]; model_info?: Record<string, unknown> };

export type OllamaModelEntry = {
	id: string;
	contextWindow: number;
	reasoning?: true;
	thinkingLevelMap?: Record<string, string | null>;
	input?: ("text" | "image")[];
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
};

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

export function buildModelEntry(id: string, probe: OllamaShowProbe): OllamaModelEntry {
	const capabilities = probe.capabilities ?? [];
	const entry: OllamaModelEntry = {
		id,
		contextWindow: contextWindowFromProbe(probe) ?? FALLBACK_CONTEXT_WINDOW,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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

		const entry = buildModelEntry(id, probe);
		writeFileSync(MODELS_PATH, mergeModel(existing, entry), "utf8");
		const costNote = id.endsWith(":cloud") ? " — cost reports as $0 until you add a price to models.json" : "";
		// No ctx.reload(): opening /model re-reads models.json, and reloading the extension
		// runtime here raises a stale-ctx error after every successful add.
		ctx.ui.notify(`Added ${id} (context ${entry.contextWindow})${costNote} — open /model to use it`, "info");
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
