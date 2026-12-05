import test from "node:test";
import assert from "node:assert/strict";
import {
	FALLBACK_CONTEXT_WINDOW,
	FREE_COST,
	OLLAMA_DEFAULTS,
	buildModelEntry,
	cloudModelId,
	contextWindowFromProbe,
	costForModel,
	parsePricing,
	isAlreadyAdded,
	isChatCapable,
	mergeModel,
	notYetAdded,
	readAddedIds,
	resolveModelIdFrom,
} from "../extensions/ollama-add.ts";

test("cloudModelId appends :cloud to a bare catalog name", () => {
	assert.equal(cloudModelId("glm-5.3"), "glm-5.3:cloud");
});

test("cloudModelId appends :cloud to a catalog name that already has a tag", () => {
	assert.equal(cloudModelId("deepseek-v4.1-flash:1017"), "deepseek-v4.1-flash:1017:cloud");
	assert.equal(cloudModelId("gpt-oss:120b"), "gpt-oss:120b:cloud");
});

test("contextWindowFromProbe reads the family-prefixed context length", () => {
	const probe = { model_info: { "deepseek_v41.context_length": 1048576, "deepseek_v41.embedding_length": 0 } };
	assert.equal(contextWindowFromProbe(probe), 1048576);
});

test("contextWindowFromProbe returns undefined when absent or non-numeric", () => {
	assert.equal(contextWindowFromProbe({ model_info: { "x.embedding_length": 0 } }), undefined);
	assert.equal(contextWindowFromProbe({ model_info: { "x.context_length": "lots" } }), undefined);
	assert.equal(contextWindowFromProbe({}), undefined);
});

test("buildModelEntry maps vision and thinking capabilities", () => {
	const entry = buildModelEntry("deepseek-v4.1-flash:cloud", {
		capabilities: ["completion", "thinking", "tools", "vision"],
		model_info: { "deepseek_v41.context_length": 1048576 },
	});
	assert.deepEqual(entry, {
		id: "deepseek-v4.1-flash:cloud",
		contextWindow: 1048576,
		reasoning: true,
		thinkingLevelMap: {
			off: "none",
			minimal: null,
			low: "low",
			medium: "medium",
			high: "xhigh",
			xhigh: "xhigh",
			max: "xhigh",
		},
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	});
});

test("buildModelEntry omits vision, thinking, and falls back on context window", () => {
	const entry = buildModelEntry("coder:7b", { capabilities: ["completion", "tools"], model_info: {} });
	assert.deepEqual(entry, {
		id: "coder:7b",
		contextWindow: FALLBACK_CONTEXT_WINDOW,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	});
});

test("isChatCapable keeps completion models and rejects embedding or speech", () => {
	assert.equal(isChatCapable(["completion", "tools"]), true);
	assert.equal(isChatCapable(["embedding"]), false);
	assert.equal(isChatCapable(["speech"]), false);
	assert.equal(isChatCapable(undefined), true);
});

const BASE = JSON.stringify(
	{
		providers: {
			ollama: {
				api: "openai-completions",
				apiKey: "ollama",
				baseUrl: "http://127.0.0.1:11434/v1",
				models: [
					{ id: "glm-5.3:cloud", contextWindow: 1048576, cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 } },
				],
			},
			"llamacpp-local": {
				baseUrl: "http://127.0.0.1:8080/v1",
				api: "openai-completions",
				apiKey: "local",
				models: [{ id: "Qwen3.8-27B-Heretic" }],
			},
		},
	},
	null,
	2,
);

test("readAddedIds lists ollama model ids only", () => {
	assert.deepEqual(readAddedIds(BASE), ["glm-5.3:cloud"]);
	assert.deepEqual(readAddedIds("{}"), []);
});

test("mergeModel appends a new entry and preserves everything else", () => {
	const out = mergeModel(
		BASE,
		buildModelEntry("kimi-k3.1-pro:cloud", { capabilities: ["completion"], model_info: { "k.context_length": 131072 } }),
	);
	const parsed = JSON.parse(out);
	assert.deepEqual(
		parsed.providers.ollama.models.map((m: { id: string }) => m.id),
		["glm-5.3:cloud", "kimi-k3.1-pro:cloud"],
	);
	assert.equal(parsed.providers.ollama.models[0].cost.input, 1.4);
	assert.deepEqual(parsed.providers["llamacpp-local"], JSON.parse(BASE).providers["llamacpp-local"]);
	assert.ok(out.endsWith("\n"));
	assert.equal(out, `${JSON.stringify(parsed, null, 2)}\n`);
});

test("mergeModel replaces an existing id in place instead of duplicating", () => {
	const out = mergeModel(
		BASE,
		buildModelEntry("glm-5.3:cloud", { capabilities: ["completion", "thinking"], model_info: { "g.context_length": 999 } }),
	);
	const models = JSON.parse(out).providers.ollama.models;
	assert.equal(models.length, 1);
	assert.equal(models[0].contextWindow, 999);
	assert.deepEqual(models[0].cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test("isAlreadyAdded matches the raw name and its cloud id", () => {
	assert.equal(isAlreadyAdded(BASE, "glm-5.3:cloud"), true);
	assert.equal(isAlreadyAdded(BASE, "glm-5.3"), true);
	assert.equal(isAlreadyAdded(BASE, "kimi-k3"), false);
	assert.equal(isAlreadyAdded("{}", "glm-5.3"), false);
});

test("mergeModel creates the ollama provider when absent", () => {
	const out = mergeModel("{}", buildModelEntry("x:cloud", { capabilities: ["completion"], model_info: {} }));
	assert.deepEqual(JSON.parse(out).providers.ollama, {
		...OLLAMA_DEFAULTS,
		models: [buildModelEntry("x:cloud", { capabilities: ["completion"], model_info: {} })],
	});
});

test("mergeModel throws on unparseable contents so callers can abort without writing", () => {
	assert.throws(() => mergeModel("{ not json", buildModelEntry("x:cloud", { capabilities: [] })));
});

test("resolveModelId falls back to the cloud id when the name is not a known local model", async () => {
	assert.equal(resolveModelIdFrom("glm-5.3", [], ["glm-5.3", "kimi-k3"]), "glm-5.3:cloud");
});

test("resolveModelId keeps a locally present name verbatim", async () => {
	assert.equal(resolveModelIdFrom("qwen3-coder:30b", ["qwen3-coder:30b"], []), "qwen3-coder:30b");
});

test("resolveModelId reports unknown names", async () => {
	assert.equal(resolveModelIdFrom("nope-nope", ["qwen3-coder:30b"], ["glm-5.3"]), "unknown");
});

test("resolveModelId prefers the local id when a name exists in both catalogues", async () => {
	assert.equal(resolveModelIdFrom("glm-5.3", ["glm-5.3"], ["glm-5.3"]), "glm-5.3");
});

const LEGACY_CLOUD = JSON.stringify(
	{
		providers: {
			ollama: {
				api: "openai-completions",
				apiKey: "ollama",
				baseUrl: "http://127.0.0.1:11434/v1",
				models: [
					{ id: "deepseek-v4.1-flash:1017-cloud", contextWindow: 1048576, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
				],
			},
		},
	},
	null,
	2,
);

test("isAlreadyAdded recognises the legacy -cloud id for the same catalog name", () => {
	assert.equal(isAlreadyAdded(LEGACY_CLOUD, "deepseek-v4.1-flash:1017"), true);
});

test("resolveModelIdFrom matches a local model by its base name", () => {
	assert.equal(resolveModelIdFrom("phonon", ["phonon:latest"], []), "phonon:latest");
});

test("resolveModelIdFrom still reports unknown when only the base name is close to a cloud model", () => {
	assert.equal(resolveModelIdFrom("glm", [], ["glm-5.3"]), "unknown");
});

test("notYetAdded drops names whose cloud id or legacy -cloud id is already listed", () => {
	assert.deepEqual(notYetAdded(LEGACY_CLOUD, ["deepseek-v4.1-flash:1017", "glm-5.3"]), ["glm-5.3"]);
	assert.deepEqual(notYetAdded(BASE, ["glm-5.3", "kimi-k3"]), ["kimi-k3"]);
});

test("resolveModelIdFrom accepts a pasted :cloud id", () => {
	assert.equal(resolveModelIdFrom("glm-5.3:cloud", [], ["glm-5.3"]), "glm-5.3:cloud");
	assert.equal(resolveModelIdFrom("deepseek-v4.1-flash:1017:cloud", [], ["deepseek-v4.1-flash:1017"]), "deepseek-v4.1-flash:1017:cloud");
});

const PRICING_HTML = `<table><tbody>
<tr><td class="x"><a href="/library/deepseek-v4.1-flash">deepseek-v4.1-flash</a></td><td class="x">$0.30</td><td class="x">$0.006</td><td class="x">$1.20</td></tr>
<tr><td class="x"><a href="/library/deepseek-v4.1-flash">deepseek-v4.1-flash (Off-Peak)</a></td><td class="x">$0.15</td><td class="x">$0.003</td><td class="x">$0.60</td></tr>
<tr><td class="x"><a href="/library/gpt-oss">gpt-oss:120b</a></td><td class="x">$0.15</td><td class="x">$0.014</td><td class="x">$0.60</td></tr>
<tr><td class="x"><a href="/library/clef">clef</a></td><td class="x">$0.24</td><td class="x">-</td><td class="x">-</td></tr>
</tbody></table>`;

test("parsePricing keeps standard rates and skips off-peak and incomplete rows", () => {
	const table = parsePricing(PRICING_HTML);
	assert.deepEqual(Object.keys(table).sort(), ["deepseek-v4.1-flash", "gpt-oss:120b"]);
	assert.deepEqual(table["deepseek-v4.1-flash"], { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 });
});

test("costForModel matches cloud ids, tags, and legacy -cloud spelling", () => {
	const table = parsePricing(PRICING_HTML);
	assert.deepEqual(costForModel("deepseek-v4.1-flash:cloud", table), {
		input: 0.3,
		output: 1.2,
		cacheRead: 0.006,
		cacheWrite: 0,
	});
	assert.deepEqual(costForModel("deepseek-v4.1-flash:1017-cloud", table)?.input, 0.3);
	assert.deepEqual(costForModel("gpt-oss:120b:cloud", table)?.cacheRead, 0.014);
	assert.equal(costForModel("qwen3.5:397b:cloud", table), undefined);
});

test("buildModelEntry uses supplied pricing and defaults to free", () => {
	const priced = buildModelEntry("deepseek-v4.1-flash:cloud", { capabilities: ["completion"] }, {
		input: 0.3,
		output: 1.2,
		cacheRead: 0.006,
		cacheWrite: 0,
	});
	assert.deepEqual(priced.cost, { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 });
	assert.deepEqual(buildModelEntry("x", { capabilities: ["completion"] }).cost, FREE_COST);
});
