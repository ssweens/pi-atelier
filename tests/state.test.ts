import { disposeAfterTest } from "./helpers/cleanup.js";
import { DEFAULT_CONFIG, resolveDisplayLayers } from "../src/config.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AtelierRuntime, type RuntimeDependencies } from "../src/state.js";
import type { DisplayLayerState } from "../src/types.js";

afterEach(() => {
	vi.useRealTimers();
});

const assistant = {
	type: "message",
	message: {
		role: "assistant",
		content: [{ type: "text", text: "private-message-sentinel" }],
		usage: { input: 100, output: 20, cacheRead: 900, cacheWrite: 0, cost: { total: 0.01 } },
	},
};

const cleanInspection = {
	kind: "available" as const,
	root: "/repo",
	relativeCwd: "",
	branch: "main",
	snapshot: {
		trackedFiles: 0,
		untrackedFiles: 0,
		linesAdded: 0,
		linesRemoved: 0,
		binaryFiles: 0,
		submodules: 0,
		conflicts: 0,
	},
};

function fakeContext(entries: unknown[] = [assistant]) {
	return {
		model: { id: "model", provider: "provider", reasoning: true },
		modelRegistry: { isUsingOAuth: vi.fn().mockReturnValue(true) },
		getContextUsage: vi.fn().mockReturnValue({ tokens: 1_000, contextWindow: 10_000, percent: 10 }),
		getSystemPrompt: vi.fn().mockReturnValue(""),
		isProjectTrusted: vi.fn().mockReturnValue(true),
		sessionManager: {
			getEntries: vi.fn().mockReturnValue(entries),
			getBranch: vi.fn().mockReturnValue(entries),
			getSessionFile: vi.fn().mockReturnValue(undefined),
			getSessionId: vi.fn().mockReturnValue("session"),
		},
	};
}

function buildRuntime(
	overrides: Partial<RuntimeDependencies> & { displayLayers?: DisplayLayerState } = {},
	ctx = fakeContext(),
) {
	const displayLayers = overrides.displayLayers ?? {};
	return disposeAfterTest(
		new AtelierRuntime({
			pi: {
				events: { on: vi.fn(() => () => undefined) },
				getThinkingLevel: vi.fn(() => "medium"),
				getCommands: vi.fn(() => []),
				exec: vi.fn().mockResolvedValue({ stdout: "", stderr: "", code: 1, killed: false }),
			} as never,
			ctx: ctx as never,
			config: DEFAULT_CONFIG,
			subscriptionExec: vi.fn().mockResolvedValue({ stdout: "", stderr: "", code: 1, killed: false }),
			displayProvenance: resolveDisplayLayers(displayLayers).provenance,
			autoCompact: null,
			requestRender: vi.fn(),
			...overrides,
			displayLayers,
		}),
	);
}

function createRuntime(inspectWorkspace = vi.fn().mockResolvedValue(cleanInspection), enabled = true) {
	const requestRender = vi.fn();
	const ctx = fakeContext();
	const runtime = buildRuntime({ autoCompact: true, enabled, requestRender, inspectWorkspace }, ctx);
	return { runtime, requestRender, inspectWorkspace, ctx };
}

describe("AtelierRuntime", () => {
	it("does no history/context or workspace work when initialized disabled", async () => {
		vi.useFakeTimers();
		const inspectWorkspace = vi.fn().mockResolvedValue(cleanInspection);
		const { runtime, ctx, requestRender } = createRuntime(inspectWorkspace, false);
		runtime.refreshUsage();
		runtime.scheduleWorkspacePulseRefresh();
		await runtime.flushWorkspacePulseRefresh();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(ctx.sessionManager.getEntries).not.toHaveBeenCalled();
		expect(ctx.getContextUsage).not.toHaveBeenCalled();
		expect(inspectWorkspace).not.toHaveBeenCalled();
		expect(requestRender).not.toHaveBeenCalled();
	});

	it("resynchronizes once after suspension while retaining activity and marking old workspace data stale", async () => {
		vi.useFakeTimers();
		const { runtime, ctx, inspectWorkspace, requestRender } = createRuntime();
		await runtime.flushWorkspacePulseRefresh();
		runtime.scheduleWorkspacePulseRefresh();
		runtime.setEnabled(false);
		ctx.sessionManager.getEntries.mockClear();
		ctx.getContextUsage.mockClear();
		inspectWorkspace.mockClear();
		requestRender.mockClear();
		runtime.setActivity("working");
		runtime.refreshUsage();
		runtime.scheduleWorkspacePulseRefresh();
		await runtime.flushWorkspacePulseRefresh();
		await vi.advanceTimersByTimeAsync(1_000);
		expect(ctx.sessionManager.getEntries).not.toHaveBeenCalled();
		expect(ctx.getContextUsage).not.toHaveBeenCalled();
		expect(inspectWorkspace).not.toHaveBeenCalled();
		expect(requestRender).not.toHaveBeenCalled();

		ctx.sessionManager.getEntries.mockReturnValue([assistant, assistant]);
		runtime.setEnabled(true);
		runtime.setEnabled(true);
		expect(runtime.getState()).toMatchObject({
			activity: "working",
			metrics: { output: 40 },
			workspacePulse: { status: "stale" },
		});
		expect(ctx.sessionManager.getEntries).toHaveBeenCalledOnce();
		expect(ctx.getContextUsage).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(0);
		expect(inspectWorkspace).toHaveBeenCalledOnce();
		expect(runtime.getState().workspacePulse.status).toBe("clean");
	});

	it("derives metrics without retaining message content", () => {
		const { runtime } = createRuntime();
		runtime.refreshUsage();
		expect(runtime.getState()).toMatchObject({
			modelId: "model",
			provider: "provider",
			metrics: { input: 100, output: 20, cacheRead: 900, subscription: true, autoCompact: true },
		});
		expect(JSON.stringify(runtime.getState())).not.toContain("private-message-sentinel");
	});

	it("starts inspecting and derives clean or changed Pulse states from successful inspection", async () => {
		const changed = {
			...cleanInspection,
			branch: "feature/pulse",
			snapshot: { ...cleanInspection.snapshot, trackedFiles: 2, linesAdded: 12, linesRemoved: 3 },
		};
		const inspectWorkspace = vi.fn().mockResolvedValue(changed);
		const { runtime } = createRuntime(inspectWorkspace);

		expect(runtime.getState()).toMatchObject({ workspacePulse: { status: "inspecting" } });
		await runtime.flushWorkspacePulseRefresh();

		expect(runtime.getState()).toMatchObject({
			branch: "feature/pulse",
			dirty: true,
			workspacePulse: {
				status: "changed",
				data: { branch: "feature/pulse", root: "/repo", snapshot: changed.snapshot },
			},
		});
	});

	it("keeps the Footer dirty marker tracked-only for an untracked-only Pulse", async () => {
		const untrackedOnly = {
			...cleanInspection,
			snapshot: { ...cleanInspection.snapshot, untrackedFiles: 2 },
		};
		const { runtime } = createRuntime(vi.fn().mockResolvedValue(untrackedOnly));

		await runtime.flushWorkspacePulseRefresh();

		expect(runtime.getState()).toMatchObject({
			dirty: false,
			workspacePulse: { status: "changed", data: { snapshot: { untrackedFiles: 2 } } },
		});
	});

	it("preserves the last successful Pulse as stale when a later inspection fails", async () => {
		const inspectWorkspace = vi
			.fn()
			.mockResolvedValueOnce(cleanInspection)
			.mockResolvedValueOnce({ kind: "unavailable" });
		const { runtime } = createRuntime(inspectWorkspace);

		await runtime.flushWorkspacePulseRefresh();
		await runtime.flushWorkspacePulseRefresh();

		expect(runtime.getState()).toMatchObject({
			branch: "main",
			dirty: false,
			workspacePulse: {
				status: "stale",
				data: { branch: "main", root: "/repo", snapshot: cleanInspection.snapshot },
			},
		});
	});

	it("does not invalidate rendering when a refresh confirms the same Pulse", async () => {
		const inspectWorkspace = vi.fn().mockResolvedValue(cleanInspection);
		const { runtime, requestRender } = createRuntime(inspectWorkspace);
		await runtime.flushWorkspacePulseRefresh();
		requestRender.mockClear();

		await runtime.flushWorkspacePulseRefresh();

		expect(requestRender).not.toHaveBeenCalled();
	});

	it("reports context-free inert state once disposed without consulting the retired context", async () => {
		const { runtime, ctx } = createRuntime();
		runtime.setActivity("working");
		await runtime.flushWorkspacePulseRefresh();
		expect(runtime.getState()).toMatchObject({
			activity: "working",
			branch: "main",
			metrics: { contextTokens: 1_000, contextWindow: 10_000, contextPercent: 10 },
		});
		ctx.getContextUsage.mockImplementation(() => {
			throw new Error("retired context is unavailable");
		});

		expect(() => runtime.dispose()).not.toThrow();

		const state = runtime.getState();
		expect(state.branch).toBeUndefined();
		expect(state.activity).toBe("ready");
		expect(state.dirty).toBe(false);
		expect(state.extensionStatuses).toEqual([]);
		expect(state.metrics).toMatchObject({
			usageAvailable: false,
			costAvailable: false,
			contextTokens: null,
			contextWindow: 0,
			contextPercent: null,
		});
		expect(state.workspacePulse).toEqual({ status: "unavailable" });
	});

	it("keeps a work cycle active without a decorative label", () => {
		const { runtime, requestRender } = createRuntime();
		requestRender.mockClear();

		runtime.setActivity("working");
		runtime.setActivity("working");
		runtime.refreshUsage();

		expect(runtime.getState()).toMatchObject({ activity: "working" });
		expect(requestRender).toHaveBeenCalledTimes(2);
	});

	it("recomputes Session Display patches from retained lower layers with provenance", () => {
		const requestRender = vi.fn();
		const runtime = buildRuntime(
			{ displayLayers: { user: { density: "compact" } }, requestRender },
			fakeContext([]),
		);
		requestRender.mockClear();

		runtime.replaceSessionDisplayOverride({
			segmentLayout: DEFAULT_CONFIG.segmentLayout.map((entry) =>
				entry.id === "performance" ? { ...entry, visible: true } : { ...entry },
			),
		});

		expect(runtime.getDisplaySettings()).toMatchObject({ preset: "custom", density: "compact" });
		expect(runtime.getDisplaySettings().segmentLayout).toContainEqual({ id: "performance", visible: true });
		expect(runtime.getDisplayProvenance()).toMatchObject({ density: "user", order: "session" });
		expect(runtime.getDisplayProvenance().visibility.performance).toBe("session");
		expect(requestRender).toHaveBeenCalledOnce();

		runtime.clearSessionDisplayOverride();
		expect(runtime.getDisplaySettings()).toMatchObject({ density: "compact" });
		expect(runtime.getDisplaySettings().segmentLayout).toContainEqual({ id: "performance", visible: false });
		expect(runtime.getDisplayProvenance()).toMatchObject({ density: "user", order: "product" });
		expect(requestRender).toHaveBeenCalledTimes(2);
	});

	it("snapshots and replaces raw Session Display overrides without aliasing", () => {
		const { runtime } = createRuntime();
		runtime.replaceSessionDisplayOverride({
			density: "compact",
			segmentLayout: DEFAULT_CONFIG.segmentLayout,
		});
		const snapshot = runtime.getSessionDisplayOverride();
		expect(snapshot).toMatchObject({ density: "compact" });
		if (snapshot?.segmentLayout) snapshot.segmentLayout[0]!.visible = true;
		expect(runtime.getSessionDisplayOverride()?.segmentLayout?.[0]?.visible).toBe(false);
		runtime.clearSessionDisplayOverride();
		expect(runtime.getSessionDisplayOverride()).toBeUndefined();
	});

	it("recomputes trusted Project precedence after a successful User Display save", () => {
		const runtime = buildRuntime({ displayLayers: { project: { density: "comfortable" } } }, fakeContext([]));
		runtime.applySavedUserDisplayPatch({ density: "compact" });
		expect(runtime.getDisplaySettings().density).toBe("comfortable");
		expect(runtime.getDisplayProvenance().density).toBe("project");
		expect(runtime.getSessionDisplayOverride()).toBeUndefined();
	});

	it("starts the next work cycle without a decorative label and still updates configuration", () => {
		const { runtime, requestRender } = createRuntime();
		requestRender.mockClear();

		runtime.setActivity("working");
		runtime.setActivity("ready");
		runtime.setActivity("working");
		runtime.setConfig({ ...DEFAULT_CONFIG, preset: "minimal" });

		expect(runtime.getState()).toMatchObject({ activity: "working" });
		expect(runtime.getConfig().preset).toBe("minimal");
		expect(requestRender).toHaveBeenCalledTimes(4);
	});

	it("reads plan usage for a subscription provider and drops it when the provider changes", async () => {
		const ctx = fakeContext();
		ctx.model = { id: "model", provider: "anthropic", reasoning: true };
		const usage = [{ provider: "claude", usage: { secondary: { usedPercent: 38 } } }];
		const exec = vi
			.fn()
			.mockResolvedValue({ stdout: JSON.stringify(usage), stderr: "", code: 0, killed: false });
		const pi = {
			events: { on: vi.fn(() => () => undefined) },
			getThinkingLevel: vi.fn(() => "medium"),
			getCommands: vi.fn(() => [
				{ name: "skill:deslop", source: "skill", sourceInfo: { path: "/s/deslop" } },
			]),
		};
		const runtime = buildRuntime({ pi: pi as never, subscriptionExec: exec }, ctx);
		await vi.waitFor(() =>
			expect(runtime.getState().subscriptionUsage).toEqual({
				windows: [{ label: "Weekly", usedPercent: 38 }],
			}),
		);
		expect(runtime.getState().skills).toMatchObject({ loaded: 1, modesInstalled: false });
		expect(exec).toHaveBeenCalledWith("codexbar", expect.arrayContaining(["claude"]), expect.anything());

		// A second refresh inside the interval reuses the reading.
		runtime.refreshUsage();
		expect(exec).toHaveBeenCalledOnce();
		expect(runtime.getState().subscriptionUsage).toBeDefined();

		ctx.modelRegistry.isUsingOAuth.mockReturnValue(false);
		runtime.refreshUsage();
		expect(runtime.getState().subscriptionUsage).toBeUndefined();
		expect(exec).toHaveBeenCalledOnce();
	});
});
