import { basename, dirname, join } from "node:path";
import { isRecord, sanitizeInline } from "./text.js";

/** Session entry type written by pi-skill-modes; its `active` list names the modes that are on. */
const SKILL_MODES_STATE_ENTRY = "skill-modes";
const RECENT_SKILL_LIMIT = 3;
/** Pi expands `/skill:name` into a user message that starts with this block. */
const SKILL_BLOCK = /^<skill name="([^"]+)" location="[^"]+">/;
const SKILL_DEFINITIONS = /<available_skills>[\s\S]*<\/available_skills>/;
const SKILL_FILE = /(?:^|[\\/])SKILL\.md$/;
/**
 * Characters per token for a skill definitions block, measured on a real 21k-character block:
 * 2.7 from Claude's reported prompt tokens (claude-fable-5-2), 4.3 from tiktoken's o200k_base.
 * Claude's tokenizer is not published, so a bundled tokenizer would be less accurate there.
 */
const charsPerToken = (modelId: string | undefined): number =>
	modelId && /claude/i.test(modelId) ? 2.7 : 4.3;

export interface SkillsSnapshot {
	loaded: number;
	/** Most recently used first. */
	recent: readonly string[];
	/** Estimated tokens of the skill definitions in the system prompt. */
	definitionTokens: number;
	modesInstalled: boolean;
}

export interface SkillCommandLike {
	name: string;
	source: string;
	sourceInfo?: { path?: string };
}

export interface SkillsSnapshotInput {
	commands: readonly SkillCommandLike[];
	branch: readonly unknown[];
	systemPrompt: string;
	modelId?: string;
}

function userText(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	const first = content.find((part) => isRecord(part) && part.type === "text");
	return isRecord(first) && typeof first.text === "string" ? first.text : undefined;
}

/** Skills invoked with `/skill:name` or loaded by reading their SKILL.md, most recent first. */
function recentSkills(branch: readonly unknown[], nameByFile: ReadonlyMap<string, string>): string[] {
	const recent: string[] = [];
	const add = (name: string | undefined): void => {
		const clean = name ? sanitizeInline(name) : "";
		if (clean && !recent.includes(clean)) recent.push(clean);
	};
	for (let index = branch.length - 1; index >= 0 && recent.length < RECENT_SKILL_LIMIT; index -= 1) {
		const entry = branch[index];
		if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) continue;
		const { role, content } = entry.message;
		if (role === "user") {
			add(SKILL_BLOCK.exec(userText(content) ?? "")?.[1]);
		} else if (role === "assistant" && Array.isArray(content)) {
			for (let part = content.length - 1; part >= 0; part -= 1) {
				const call = content[part];
				if (!isRecord(call) || call.type !== "toolCall" || call.name !== "read") continue;
				const path = isRecord(call.arguments) ? call.arguments.path : undefined;
				if (typeof path !== "string" || !SKILL_FILE.test(path)) continue;
				add(nameByFile.get(path) ?? basename(dirname(path)));
			}
		}
	}
	return recent.slice(0, RECENT_SKILL_LIMIT);
}

export function readSkillsSnapshot({
	commands,
	branch,
	systemPrompt,
	modelId,
}: SkillsSnapshotInput): SkillsSnapshot {
	const nameByFile = new Map<string, string>();
	let loaded = 0;
	let modesInstalled = false;
	for (const command of commands) {
		const path = command.sourceInfo?.path;
		if (command.source === "skill") {
			loaded += 1;
			// A skill command's source path names either the SKILL.md file or its directory.
			if (path)
				nameByFile.set(
					path.endsWith(".md") ? path : join(path, "SKILL.md"),
					command.name.replace(/^skill:/, ""),
				);
		} else if (command.source === "extension" && path?.includes("pi-skill-modes")) {
			modesInstalled = true;
		}
	}
	const definitions = SKILL_DEFINITIONS.exec(systemPrompt)?.[0].length ?? 0;
	return {
		loaded,
		recent: recentSkills(branch, nameByFile),
		definitionTokens: Math.ceil(definitions / charsPerToken(modelId)),
		modesInstalled,
	};
}

/** Active mode names from the latest pi-skill-modes state entry on the branch. */
export function activeSkillModes(branch: readonly unknown[]): string[] {
	for (let index = branch.length - 1; index >= 0; index -= 1) {
		const entry = branch[index];
		if (!isRecord(entry) || entry.type !== "custom" || entry.customType !== SKILL_MODES_STATE_ENTRY) continue;
		const active = isRecord(entry.data) ? entry.data.active : undefined;
		if (!Array.isArray(active)) continue;
		return active
			.filter((name): name is string => typeof name === "string")
			.map(sanitizeInline)
			.filter(Boolean);
	}
	return [];
}
