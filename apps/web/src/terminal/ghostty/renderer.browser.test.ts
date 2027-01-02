import { describe, expect, it } from "vite-plus/test";

import type { GhosttyCell, GhosttySnapshot } from "@t3tools/terminal-ghostty/core";
import { renderGhosttySnapshot } from "@t3tools/terminal-ghostty/renderer";

const background = { r: 255, g: 255, b: 255 };

const blank: GhosttyCell = {
  text: "",
  wide: 0,
  foreground: { r: 0, g: 0, b: 0 },
  background,
  bold: false,
  italic: false,
  invisible: false,
  strikethrough: false,
  overline: false,
  underline: false,
  selected: false,
  usesDefaultBackground: true,
};

/** Counts device pixels that are not the terminal background. */
function pixelsOffBackground(context: CanvasRenderingContext2D): number {
  const { data } = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
  let count = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index] !== 255 || data[index + 1] !== 255 || data[index + 2] !== 255) count += 1;
  }
  return count;
}

function alphaAt(context: CanvasRenderingContext2D, x: number, y: number): number {
  const scale = context.getTransform().a;
  const pixelX = Math.max(0, Math.min(context.canvas.width - 1, Math.round(x * scale)));
  const pixelY = Math.max(0, Math.min(context.canvas.height - 1, Math.round(y * scale)));
  return context.getImageData(pixelX, pixelY, 1, 1).data[3] ?? 0;
}

/** A 40 by 60 CSS pixel canvas drawn at the given device pixel ratio. */
function scaledContext(scale: number, alpha = false): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(40 * scale);
  canvas.height = Math.round(60 * scale);
  const context = canvas.getContext("2d", { alpha });
  if (!context) throw new Error("2D canvas unavailable");
  context.setTransform(scale, 0, 0, scale, 0, 0);
  return context;
}

const layout = {
  metrics: { width: 7.8, height: 17, baseline: 13 },
  fontSize: 13,
  fontFamily: "monospace",
  padding: 4,
  originY: 4,
};

function row(cells: readonly GhosttyCell[]): GhosttySnapshot["rowData"][number] {
  return {
    cells,
    text: cells
      .map((cell) => cell.text || " ")
      .join("")
      .trimEnd(),
    isWrapContinuation: false,
    wrapsToNext: false,
  };
}

function snapshot(
  rows: readonly (readonly GhosttyCell[])[],
  options?: Partial<GhosttySnapshot>,
): GhosttySnapshot {
  const rowData = rows.map((cells) => row(cells));
  return {
    cols: 3,
    rows: rowData.length,
    foreground: { r: 0, g: 0, b: 0 },
    background,
    cursor: { r: 0, g: 0, b: 0 },
    cursorX: -1,
    cursorY: -1,
    cursorVisible: false,
    cursorBlinking: false,
    cursorStyle: 1,
    dirtyRows: new Set(),
    rowData,
    ...options,
  };
}

describe.each([1.25, 2.2])("renderGhosttySnapshot at a %sx device pixel ratio", (scale) => {
  it.each([
    ["bar", 0],
    ["block", 1],
  ])("erases a %s cursor completely when it blinks off", (_name, cursorStyle) => {
    const context = scaledContext(scale);
    const testSnapshot: GhosttySnapshot = {
      cols: 3,
      rows: 3,
      foreground: { r: 0, g: 0, b: 0 },
      background,
      cursor: { r: 0, g: 0, b: 0 },
      cursorX: 2,
      cursorY: 1,
      cursorVisible: true,
      cursorBlinking: true,
      cursorStyle,
      dirtyRows: new Set(),
      rowData: [0, 1, 2].map(() => ({
        cells: [blank, blank, blank],
        text: "",
        isWrapContinuation: false,
        wrapsToNext: false,
      })),
    };
    const options = { ...layout, context, snapshot: testSnapshot };

    renderGhosttySnapshot({ ...options, forceFull: true, cursorOn: true });
    expect(pixelsOffBackground(context)).toBeGreaterThan(0);

    renderGhosttySnapshot({ ...options, forceFull: false, cursorOn: false, previousCursorY: 1 });
    expect(pixelsOffBackground(context)).toBe(0);
  });

  it("leaves default cells transparent and paints explicit backgrounds opaquely", () => {
    const context = scaledContext(scale, true);
    const explicit: GhosttyCell = {
      ...blank,
      text: "X",
      usesDefaultBackground: false,
      background: { r: 12, g: 34, b: 56 },
    };
    const inverse: GhosttyCell = {
      ...blank,
      text: "I",
      foreground: background,
      background: { r: 0, g: 0, b: 0 },
      usesDefaultBackground: false,
    };
    const testSnapshot = snapshot(
      [
        [blank, blank, blank],
        [explicit, inverse, blank],
        [blank, blank, blank],
      ],
      { dirtyRows: new Set([1]) },
    );

    renderGhosttySnapshot({
      ...layout,
      context,
      snapshot: testSnapshot,
      transparentBackground: true,
      forceFull: true,
      cursorOn: false,
    });

    expect(alphaAt(context, layout.padding, layout.originY + layout.metrics.height / 2)).toBe(0);
    expect(
      alphaAt(
        context,
        layout.padding + layout.metrics.width / 2,
        layout.originY + layout.metrics.height * 1.5,
      ),
    ).toBe(255);
    expect(
      alphaAt(
        context,
        layout.padding + layout.metrics.width * 1.5,
        layout.originY + layout.metrics.height * 1.5,
      ),
    ).toBe(255);
    expect(alphaAt(context, layout.padding, layout.originY + layout.metrics.height * 2.5)).toBe(0);
  });

  it("matches a full transparent render on dirty rows and leaves neighbors clear", () => {
    const context = scaledContext(scale, true);
    const explicit: GhosttyCell = {
      ...blank,
      text: "X",
      usesDefaultBackground: false,
      background: { r: 90, g: 10, b: 20 },
    };
    const testSnapshot = snapshot(
      [
        [blank, blank, blank],
        [explicit, blank, blank],
        [blank, blank, blank],
      ],
      { dirtyRows: new Set([1]) },
    );

    const full = scaledContext(scale, true);
    renderGhosttySnapshot({
      ...layout,
      context: full,
      snapshot: testSnapshot,
      transparentBackground: true,
      forceFull: true,
      cursorOn: false,
    });
    renderGhosttySnapshot({
      ...layout,
      context,
      snapshot: testSnapshot,
      transparentBackground: true,
      forceFull: false,
      cursorOn: false,
    });

    expect(context.getImageData(0, 0, context.canvas.width, context.canvas.height).data).toEqual(
      full.getImageData(0, 0, full.canvas.width, full.canvas.height).data,
    );
  });

  it("still fills the opaque backing path unchanged", () => {
    const context = scaledContext(scale, false);
    const explicit: GhosttyCell = {
      ...blank,
      text: "X",
      usesDefaultBackground: false,
      background: { r: 0, g: 0, b: 0 },
    };
    const testSnapshot = snapshot([[explicit, blank, blank]], { dirtyRows: new Set([0]) });

    renderGhosttySnapshot({
      ...layout,
      context,
      snapshot: testSnapshot,
      forceFull: true,
      cursorOn: false,
    });

    expect(alphaAt(context, layout.padding / 2, layout.originY / 2)).toBe(255);
    expect(pixelsOffBackground(context)).toBeGreaterThan(0);
  });

  it("blends selection once over an explicit background in transparent mode", () => {
    const context = scaledContext(scale, true);
    const selected: GhosttyCell = {
      ...blank,
      text: "S",
      selected: true,
      usesDefaultBackground: false,
      background: { r: 40, g: 40, b: 40 },
    };
    const testSnapshot = snapshot([[selected, blank, blank]], { dirtyRows: new Set([0]) });

    renderGhosttySnapshot({
      ...layout,
      context,
      snapshot: testSnapshot,
      transparentBackground: true,
      selectionBackground: "rgba(0, 120, 215, 0.35)",
      forceFull: false,
      cursorOn: false,
    });

    const sampleX = layout.padding + layout.metrics.width / 2;
    const sampleY = layout.originY + layout.metrics.height / 2;
    expect(alphaAt(context, sampleX, sampleY)).toBe(255);
  });
});
