import test from "node:test";
import assert from "node:assert/strict";
import {
	FALLBACK_CONTEXT_WINDOW,
	buildModelEntry,
	cloudModelId,
	contextWindowFromProbe,
	isChatCapable,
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
