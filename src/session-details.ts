import { hostname, networkInterfaces } from "node:os";
import { type ExtensionContext, VERSION } from "@earendil-works/pi-coding-agent";

const SWEAR =
	/\b(fuck|fucking|fucked|shit|shitty|damn|bitch|asshole|wtf|bullshit|crap|dick|piss|motherfucker)\b/gi;
const SWEAR_JAR_CENTS = 25;
const DAY_MS = 86_400_000;

/** Machine and conversation facts the sidebar shows beside its own activity and workspace data. */
export interface SessionDetails {
	/** Short hostname and first external IPv4 address, as `host@address`. */
	host: string;
	piVersion: string;
	/** Epoch milliseconds of the newest message on the branch; undefined before the first one. */
	lastActiveAt: number | undefined;
	/** Swear words in the user's messages on the current branch. */
	swearCount: number;
}

function hostAddress(): string {
	const name = hostname();
	const short = name.split(".")[0] || name;
	for (const addresses of Object.values(networkInterfaces())) {
		for (const address of addresses ?? []) {
			if (!address.internal && address.family === "IPv4") return `${short}@${address.address}`;
		}
	}
	return `${short}@127.0.0.1`;
}

/** Swear words in a message's text; non-text parts count for nothing. */
export function countSwears(content: unknown): number {
	if (typeof content === "string") return content.match(SWEAR)?.length ?? 0;
	if (!Array.isArray(content)) return 0;
	let count = 0;
	for (const part of content) {
		if (typeof part === "string") count += part.match(SWEAR)?.length ?? 0;
		else if (part && typeof part === "object" && "text" in part && typeof part.text === "string")
			count += part.text.match(SWEAR)?.length ?? 0;
	}
	return count;
}

/** Details for the current branch: the host is read now, the rest from the branch's messages. */
export function reconstructSessionDetails(ctx: ExtensionContext): SessionDetails {
	let lastActiveAt: number | undefined;
	let swearCount = 0;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message") continue;
		const at = Date.parse(entry.timestamp);
		if (!Number.isNaN(at)) lastActiveAt = at;
		if (entry.message.role === "user") swearCount += countSwears(entry.message.content);
	}
	return { host: hostAddress(), piVersion: VERSION || "unknown", lastActiveAt, swearCount };
}

export const formatSwearJar = (swearCount: number): string =>
	`$${((swearCount * SWEAR_JAR_CENTS) / 100).toFixed(2)}`;

/** Local time as `Today 14:05`, `Yesterday 14:05`, `3 days ago 14:05`, or `2026-12-01 14:05` past a week. */
export function formatLastActive(at: number, now: number): string {
	const date = new Date(at);
	const today = new Date(now);
	const pad = (value: number): string => String(value).padStart(2, "0");
	const daysAgo = Math.round(
		(new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() -
			new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) /
			DAY_MS,
	);
	const day =
		daysAgo === 0
			? "Today"
			: daysAgo === 1
				? "Yesterday"
				: daysAgo >= 2 && daysAgo <= 6
					? `${daysAgo} days ago`
					: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
	return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
