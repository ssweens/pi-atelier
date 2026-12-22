import { describe, expect, it } from "vitest";
import {
	countSwears,
	formatLastActive,
	formatSwearJar,
	reconstructSessionDetails,
} from "../src/session-details.js";

const at = (year: number, month: number, day: number, hour: number, minute: number): number =>
	new Date(year, month - 1, day, hour, minute).getTime();

describe("session details", () => {
	it("counts swear words in string and text-part content only", () => {
		expect(countSwears("well shit, this damn thing")).toBe(2);
		expect(countSwears([{ type: "text", text: "WTF" }, { type: "image", data: "shit" }, "crap"])).toBe(2);
		expect(countSwears("shitake classic")).toBe(0);
		expect(countSwears(undefined)).toBe(0);
	});

	it("prices the jar at a quarter per word", () => {
		expect(formatSwearJar(0)).toBe("$0.00");
		expect(formatSwearJar(3)).toBe("$0.75");
	});

	it("formats the last activity relative to the local day", () => {
		const now = at(2026, 12, 21, 9, 30);
		expect(formatLastActive(at(2026, 12, 21, 8, 5), now)).toBe("Today 08:05");
		expect(formatLastActive(at(2026, 12, 20, 23, 59), now)).toBe("Yesterday 23:59");
		expect(formatLastActive(at(2026, 12, 18, 14, 0), now)).toBe("3 days ago 14:00");
		expect(formatLastActive(at(2026, 12, 1, 14, 0), now)).toBe("2026-12-01 14:00");
	});

	it("rebuilds the count and last activity from the branch's messages", () => {
		const branch = [
			{ type: "message", timestamp: "2026-12-20T10:00:00.000Z", message: { role: "user", content: "damn" } },
			{ type: "model_change", timestamp: "2026-12-20T12:00:00.000Z" },
			{
				type: "message",
				timestamp: "2026-12-20T11:00:00.000Z",
				message: { role: "assistant", content: [{ type: "text", text: "shit happens" }] },
			},
		];
		const details = reconstructSessionDetails({ sessionManager: { getBranch: () => branch } } as never);
		expect(details.swearCount).toBe(1);
		expect(details.lastActiveAt).toBe(Date.parse("2026-12-20T11:00:00.000Z"));
		expect(details.host).toMatch(/^[^@]+@\d+\.\d+\.\d+\.\d+$/);
		expect(details.piVersion).toMatch(/\d/);
	});
});
