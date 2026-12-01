import { describe, expect, it } from "vitest";
import { activeSkillModes, readSkillsSnapshot } from "../src/skills.js";

const skill = (name: string, path: string) => ({
	name: `skill:${name}`,
	source: "skill",
	sourceInfo: { path },
});
const user = (content: unknown) => ({ type: "message", message: { role: "user", content } });
const read = (...paths: string[]) => ({
	type: "message",
	message: {
		role: "assistant",
		content: paths.map((path) => ({ type: "toolCall", name: "read", arguments: { path } })),
	},
});
const modes = (active: unknown) => ({ type: "custom", customType: "skill-modes", data: { active } });

describe("skills snapshot", () => {
	it("counts loaded skills and estimates the definitions block per model family", () => {
		const block = `<available_skills>${"x".repeat(393)}</available_skills>`;
		const estimate = (modelId: string) =>
			readSkillsSnapshot({ commands: [], branch: [], systemPrompt: block, modelId }).definitionTokens;
		expect(block).toHaveLength(430);
		expect(estimate("gpt-5.6-sol")).toBe(100);
		expect(estimate("anthropic/claude-fable-5-2")).toBe(160);
		expect(
			readSkillsSnapshot({
				commands: [
					skill("deslop", "/skills/deslop/SKILL.md"),
					skill("huddle", "/skills/huddle"),
					{ name: "atelier", source: "extension", sourceInfo: { path: "/ext/pi-atelier/index.ts" } },
				],
				branch: [],
				systemPrompt: `intro\n${block}\noutro`,
			}),
		).toEqual({ loaded: 2, recent: [], definitionTokens: 100, modesInstalled: false });
	});

	it("lists invoked and read skills once each, most recent first", () => {
		const { recent } = readSkillsSnapshot({
			commands: [skill("renamed", "/skills/dir-name"), skill("deslop", "/skills/deslop/SKILL.md")],
			branch: [
				user('<skill name="deslop" location="/skills/deslop/SKILL.md">\nbody\n</skill>\n\ntrim it'),
				read("/skills/dir-name/SKILL.md", "/elsewhere/unlisted/SKILL.md", "/skills/notes.md"),
				user([{ type: "text", text: 'mentions <skill name="fake" location="x"> mid-message' }]),
				read("/skills/deslop/SKILL.md"),
			],
			systemPrompt: "",
		});
		expect(recent).toEqual(["deslop", "unlisted", "renamed"]);
	});

	it("keeps only the three most recent skills", () => {
		const { recent } = readSkillsSnapshot({
			commands: [],
			branch: Array.from({ length: 7 }, (_, index) => read(`/skills/s${index}/SKILL.md`)),
			systemPrompt: "",
		});
		expect(recent).toEqual(["s6", "s5", "s4"]);
	});

	it("detects pi-skill-modes and reads the latest active modes", () => {
		expect(
			readSkillsSnapshot({
				commands: [
					{ name: "modes", source: "extension", sourceInfo: { path: "/git/pi-skill-modes/src/index.ts" } },
				],
				branch: [],
				systemPrompt: "",
			}).modesInstalled,
		).toBe(true);
		expect(
			activeSkillModes([modes(["direct-mode"]), read("/a/SKILL.md"), modes(["iterate-mode", 3])]),
		).toEqual(["iterate-mode"]);
		expect(activeSkillModes([modes(["direct-mode"]), modes([])])).toEqual([]);
		expect(activeSkillModes([])).toEqual([]);
	});
});
