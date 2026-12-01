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
