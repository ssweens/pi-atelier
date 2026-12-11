import { spawn } from "node:child_process";
import type { ExecResult } from "@earendil-works/pi-coding-agent";
import { isRecord, sanitizeInline } from "./text.js";

/** One rate-limit window of the provider's subscription plan. */
export interface SubscriptionWindow {
	label: string;
	usedPercent: number;
	/** Epoch milliseconds at which the window resets, when the provider reports it. */
	resetsAt?: number;
}

export interface SubscriptionUsage {
	windows: readonly SubscriptionWindow[];
}

export type SubscriptionUsageExec = (
	command: string,
	args: string[],
	options: { signal: AbortSignal; timeout: number },
) => Promise<ExecResult>;

const CODEXBAR_TIMEOUT_MS = 15_000;

/**
 * Runs a command in its own session, with no controlling terminal.
 *
 * `pi.exec` children share Pi's terminal. The CodexBar CLI starts an interactive
 * login shell (`zsh -l -i -c`) to read PATH, and that shell takes the terminal's
 * foreground process group. Pi is then a background job, and macOS stops it with
 * SIGTTIN on its next keystroke read. A new session cannot take the terminal.
 */
export const execDetached: SubscriptionUsageExec = (command, args, { signal, timeout }) =>
	new Promise((resolve, reject) => {
		const child = spawn(command, args, { detached: true, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		let killed = false;
		const kill = () => {
			if (killed || child.pid === undefined) return;
			killed = true;
			try {
				process.kill(-child.pid, "SIGKILL");
			} catch {
				// The process group has already exited.
			}
		};
		const timer = setTimeout(kill, timeout);
		signal.addEventListener("abort", kill, { once: true });
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
		const finish = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", kill);
		};
		child.on("error", (error) => {
			finish();
			reject(error);
		});
		child.on("close", (code) => {
			finish();
			resolve({ stdout, stderr, code: code ?? 1, killed, truncated: false });
		});
		if (signal.aborted) kill();
	});
const WINDOW_SLOTS = ["primary", "secondary", "tertiary"] as const;
const SLOT_LABEL = { primary: "Session", secondary: "Weekly", tertiary: "Extra" } as const;
/** Pi provider IDs whose CodexBar name differs; other IDs are passed through unchanged. */
const CODEXBAR_PROVIDER: Record<string, string> = {
	anthropic: "claude",
	"claude-code": "claude",
	"openai-codex": "codex",
	"github-copilot": "copilot",
	"google-gemini-cli": "gemini",
	"google-antigravity": "antigravity",
};

/** The CodexBar provider for a Pi provider ID, or undefined when the ID cannot be a CLI argument. */
export function codexbarProvider(provider: string | undefined): string | undefined {
	if (!provider) return undefined;
	const name = CODEXBAR_PROVIDER[provider] ?? provider;
	return /^[a-z0-9][a-z0-9-]*$/.test(name) ? name : undefined;
}

/** Extract the plan windows for `provider` from `codexbar usage --format json` output. */
export function parseCodexbarUsage(stdout: string, provider: string): SubscriptionUsage | undefined {
	let payload: unknown;
	try {
		payload = JSON.parse(stdout);
	} catch {
		return undefined;
	}
	if (!Array.isArray(payload)) return undefined;
	const entry = payload.find(
		(item): item is Record<string, unknown> =>
			isRecord(item) && item.provider === provider && isRecord(item.usage),
	);
	if (!entry) return undefined;
	const usage = entry.usage as Record<string, unknown>;
	const labels = isRecord(entry.rateWindowLabels) ? entry.rateWindowLabels : {};
	const windows: SubscriptionWindow[] = [];
	for (const slot of WINDOW_SLOTS) {
		const window = usage[slot];
		if (!isRecord(window) || typeof window.usedPercent !== "number" || !Number.isFinite(window.usedPercent))
			continue;
		const reported = labels[slot];
		const label = (typeof reported === "string" && sanitizeInline(reported)) || SLOT_LABEL[slot];
		const resetsAt = typeof window.resetsAt === "string" ? Date.parse(window.resetsAt) : Number.NaN;
		windows.push({
			label,
			usedPercent: Math.min(100, Math.max(0, window.usedPercent)),
			...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
		});
	}
	return windows.length > 0 ? { windows } : undefined;
}

/** Undefined when CodexBar is missing, fails, or reports no plan windows for the provider. */
export async function readSubscriptionUsage(
	exec: SubscriptionUsageExec,
	provider: string,
	signal: AbortSignal,
): Promise<SubscriptionUsage | undefined> {
	try {
		const result = await exec("codexbar", ["usage", "--format", "json", "--provider", provider], {
			signal,
			timeout: CODEXBAR_TIMEOUT_MS,
		});
		return result.killed ? undefined : parseCodexbarUsage(result.stdout, provider);
	} catch {
		return undefined;
	}
}
