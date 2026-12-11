import { describe, expect, it, vi } from "vitest";
import {
	codexbarProvider,
	execDetached,
	parseCodexbarUsage,
	readSubscriptionUsage,
} from "../src/subscription-usage.js";

const claude = JSON.stringify([
	{
		provider: "claude",
		usage: {
			primary: { usedPercent: 12, windowMinutes: 300 },
			secondary: { usedPercent: 38, resetsAt: "2026-12-03T11:59:59Z", windowMinutes: 10080 },
			tertiary: null,
		},
		rateWindowLabels: { secondary: "Weekly\u001b[31m limit" },
	},
]);

describe("subscription usage", () => {
	it("maps Pi providers to CodexBar names and rejects unsafe arguments", () => {
		expect(codexbarProvider("anthropic")).toBe("claude");
		expect(codexbarProvider("claude-code")).toBe("claude");
		expect(codexbarProvider("openai-codex")).toBe("codex");
		expect(codexbarProvider("zai")).toBe("zai");
		expect(codexbarProvider("--all-accounts")).toBeUndefined();
		expect(codexbarProvider(undefined)).toBeUndefined();
	});

	it("reads plan windows with sanitized labels and reset times", () => {
		expect(parseCodexbarUsage(claude, "claude")).toEqual({
			windows: [
				{ label: "Session", usedPercent: 12 },
				{ label: "Weekly limit", usedPercent: 38, resetsAt: Date.parse("2026-12-03T11:59:59Z") },
			],
		});
	});

	it("treats errors, other providers, and malformed output as unavailable", () => {
		expect(parseCodexbarUsage(claude, "codex")).toBeUndefined();
		expect(parseCodexbarUsage('[{"provider":"zai","error":{"message":"no plan"}}]', "zai")).toBeUndefined();
		expect(parseCodexbarUsage('[{"provider":"zai","usage":{"primary":null}}]', "zai")).toBeUndefined();
		expect(parseCodexbarUsage("not json", "claude")).toBeUndefined();
	});

	it("queries one provider and survives a missing CLI", async () => {
		const signal = new AbortController().signal;
		const exec = vi.fn().mockResolvedValue({ stdout: claude, stderr: "", code: 0, killed: false });
		await expect(readSubscriptionUsage(exec, "claude", signal)).resolves.toMatchObject({
			windows: [{ label: "Session" }, { label: "Weekly limit" }],
		});
		expect(exec).toHaveBeenCalledWith(
			"codexbar",
			["usage", "--format", "json", "--provider", "claude"],
			expect.objectContaining({ signal }),
		);
		await expect(
			readSubscriptionUsage(vi.fn().mockRejectedValue(new Error("ENOENT")), "claude", signal),
		).resolves.toBeUndefined();
		await expect(
			readSubscriptionUsage(
				vi.fn().mockResolvedValue({ stdout: "", stderr: "", code: 1, killed: false }),
				"claude",
				signal,
			),
		).resolves.toBeUndefined();
	});
});

describe("execDetached", () => {
	const signal = new AbortController().signal;

	it("returns the command's output and exit code", async () => {
		const result = await execDetached(
			process.execPath,
			["-e", "process.stdout.write('ok'); process.exit(3)"],
			{
				signal,
				timeout: 10_000,
			},
		);
		expect(result).toMatchObject({ stdout: "ok", code: 3, killed: false });
	});

	it("runs the child as its own process group leader, so it cannot take Pi's terminal", async () => {
		const result = await execDetached("/bin/sh", ["-c", 'echo "$$ $(ps -o pgid= -p $$)"'], {
			signal,
			timeout: 10_000,
		});
		const [pid, pgid] = result.stdout.trim().split(/\s+/);
		expect(pgid).toBe(pid);
	});

	it("kills the child when the timeout expires", async () => {
		const result = await execDetached(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], {
			signal,
			timeout: 50,
		});
		expect(result.killed).toBe(true);
	});
});
