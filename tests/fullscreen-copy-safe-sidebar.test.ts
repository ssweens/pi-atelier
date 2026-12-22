import { ScrollView, TuiAltScreen } from "@earendil-works/pi-tui";
import { DEFAULT_CONFIG } from "../src/config.js";
import { describe, expect, it, vi } from "vitest";
import { buildSidebarSnapshot, createSidebarController } from "../src/sidebar.js";
import { createSplitPaneController } from "../src/split-pane.js";
import { createInertAtelierState } from "../src/state.js";
import { stripAnsi } from "./helpers/render.js";
import { stableTuiReference } from "./helpers/stable-tui-reference.js";

const press = (x: number, y: number) => `\u001b[<0;${x};${y}M`;
const motion = (x: number, y: number) => `\u001b[<32;${x};${y}M`;
const release = (x: number, y: number) => `\u001b[<0;${x};${y}m`;

describe("fullscreen Sidebar selection", () => {
	it("removes the split child immediately when ctx.ui.custom closes its lifecycle overlay", async () => {
		const terminal = {
			columns: 120,
			rows: 8,
			write: vi.fn(),
			start: vi.fn(),
			stop: vi.fn(),
			hideCursor: vi.fn(),
			showCursor: vi.fn(),
		};
		const renderer = new TuiAltScreen(terminal as never);
		const tui = stableTuiReference(() => renderer);
		const mainWidths: number[] = [];
		renderer.setLayoutRoot({
			render: (width) => {
				mainWidths.push(width);
				return [`main:${width}`];
			},
			invalidate() {},
		});
		let closeCustom: (() => void) | undefined;
		const custom = vi.fn(
			(factory, options) =>
				new Promise<void>((resolve) => {
					const done = () => {
						tui.hideOverlay();
						resolve();
					};
					closeCustom = done;
					const component = factory(
						tui,
						{
							name: "dark",
							fg: (_color: string, text: string) => text,
							bold: (text: string) => text,
							italic: (text: string) => text,
						},
						{},
						done,
					);
					const overlayOptions =
						typeof options.overlayOptions === "function" ? options.overlayOptions() : options.overlayOptions;
					const handle = tui.showOverlay(component, overlayOptions);
					options.onHandle?.(handle);
				}),
		);
		const controller = createSidebarController({
			ctx: { cwd: "/tmp/project", mode: "tui", ui: { custom } } as never,
			getSnapshot: () => {
				throw new Error("render lifecycle marker");
			},
			getConfig: () => DEFAULT_CONFIG,
		});

		controller.show();
		tui.render(120);
		expect(mainWidths.at(-1)).toBe(80);

		closeCustom?.();
		tui.render(120);
		expect(mainWidths.at(-1)).toBe(120);
		await Promise.resolve();
		await Promise.resolve();
		expect(controller.isVisible()).toBe(false);

		controller.dispose();
	});

	it("routes a left click on a panel to the panel toggle, and ignores clicks between panels", () => {
		let deliverInput: ((data: string) => void) | undefined;
		const terminal = {
			columns: 120,
			rows: 12,
			write: vi.fn(),
			start: vi.fn((onInput: (data: string) => void) => {
				deliverInput = onInput;
			}),
			stop: vi.fn(),
			hideCursor: vi.fn(),
			showCursor: vi.fn(),
		};
		const renderer = new TuiAltScreen(terminal as never);
		const tui = stableTuiReference(() => renderer);
		renderer.setLayoutRoot(
			new ScrollView({ render: () => ["alpha", "beta"], invalidate() {} }, { primary: true }),
		);
		renderer.start();
		const custom = vi.fn((factory, options) => {
			const component = factory(
				tui,
				{ name: "dark", fg: (_color: string, text: string) => text, bold: (text: string) => text },
				{},
				() => {},
			);
			const overlayOptions =
				typeof options.overlayOptions === "function" ? options.overlayOptions() : options.overlayOptions;
			options.onHandle?.(tui.showOverlay(component, overlayOptions));
			return new Promise<void>(() => {});
		});
		const onTogglePanel = vi.fn();
		const controller = createSidebarController({
			ctx: { cwd: "/tmp/project", mode: "tui", ui: { custom } } as never,
			getSnapshot: () =>
				buildSidebarSnapshot({
					state: createInertAtelierState(true),
					cwd: "/tmp/project",
					branchEntryCount: 0,
					activeToolCount: 1,
					availableToolCount: 2,
				}),
			getConfig: () => DEFAULT_CONFIG,
			onTogglePanel,
		});
		controller.show();
		renderer.renderNow();
		const rows = tui.render(120).map(stripAnsi);
		const agentRow = rows.findIndex((row) => row.includes("AGENT"));
		const gapRow = rows.findIndex((row, index) => index > agentRow && row.slice(80).trim() === "");
		expect(agentRow).toBeGreaterThanOrEqual(0);
		expect(gapRow).toBeGreaterThan(agentRow);

		deliverInput?.(press(100, gapRow + 1));
		deliverInput?.(release(100, gapRow + 1));
		expect(onTogglePanel).not.toHaveBeenCalled();

		deliverInput?.(press(100, agentRow + 2));
		deliverInput?.(release(100, agentRow + 2));
		expect(onTogglePanel).toHaveBeenCalledExactlyOnceWith("agent");

		// A click in the transcript is not the sidebar's.
		deliverInput?.(press(3, 1));
		deliverInput?.(release(3, 1));
		expect(onTogglePanel).toHaveBeenCalledOnce();

		controller.dispose();
		renderer.stop();
	});

	it("copies transcript content without Sidebar text through Pi's stable TUI reference", () => {
		let deliverInput: ((data: string) => void) | undefined;
		const write = vi.fn();
		const terminal = {
			columns: 120,
			rows: 8,
			write,
			start: vi.fn((onInput: (data: string) => void) => {
				deliverInput = onInput;
			}),
			stop: vi.fn(),
			hideCursor: vi.fn(),
			showCursor: vi.fn(),
		};
		const renderer = new TuiAltScreen(terminal as never);
		const tui = stableTuiReference(() => renderer);
		const transcript = new ScrollView(
			{
				render: () => ["alpha", "beta", "gamma"],
				invalidate() {},
			},
			{ primary: true },
		);
		renderer.setLayoutRoot(transcript);
		renderer.start();

		const split = createSplitPaneController();
		split.attach(tui);
		split.show();
		const overlayHandle = tui.showOverlay(
			{
				render: () => ["SIDEBAR", "TOKEN BURDEN"],
				invalidate() {},
			},
			split.overlayOptions(),
		);
		renderer.renderNow();

		// The Sidebar is visibly part of the HStack, but its lifecycle overlay is
		// non-visible so Pi can bind text selection to the transcript ScrollView.
		expect(tui.render(120).join("\n")).toContain("SIDEBAR");
		expect(tui.hasOverlay()).toBe(false);

		deliverInput?.(press(1, 1));
		deliverInput?.(motion(4, 2));
		deliverInput?.(release(4, 2));

		const copyWrite = write.mock.calls
			.map(([value]) => String(value))
			.findLast((value) => value.includes("\u001b]52;c;"));
		expect(copyWrite).toBeDefined();
		const encoded = copyWrite?.match(/\u001b\]52;c;([A-Za-z0-9+/=]+)\u0007/)?.[1];
		expect(encoded).toBeDefined();
		const copied = Buffer.from(encoded ?? "", "base64").toString("utf8");
		expect(copied).toBe("alpha\nbeta");
		expect(copied).not.toContain("SIDEBAR");
		expect(copied).not.toContain("TOKEN BURDEN");

		overlayHandle.setHidden(true);
		expect(overlayHandle.isHidden()).toBe(true);
		expect(tui.render(120).join("\n")).not.toContain("SIDEBAR");
		overlayHandle.setHidden(false);
		expect(tui.render(120).join("\n")).toContain("SIDEBAR");

		tui.hideOverlay();
		expect(tui.render(120).join("\n")).not.toContain("SIDEBAR");

		overlayHandle.hide();
		expect(tui.render(120).join("\n")).not.toContain("SIDEBAR");
		expect(tui.render(120).join("\n")).not.toContain("TOKEN BURDEN");
		split.dispose();
		renderer.stop();
	});
});
