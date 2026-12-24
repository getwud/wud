import { createVuetify } from "@/plugins/vuetify";

jest.mock("@fontsource/inter", () => ({}));
jest.mock("vuetify/styles", () => ({}));

function hexToRgb(hex: string): [number, number, number] {
  const normalized = hex.replace(/^#/, "");
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045
      ? srgb / 12.92
      : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("vuetify light theme WCAG AA contrast", () => {
  const vuetify = createVuetify();
  const lightColors = vuetify.theme.themes.value.light.colors;
  const semanticColorKeys = [
    "primary",
    "secondary",
    "accent",
    "info",
    "error",
    "success",
    "warning",
  ] as const;

  const WCAG_AA_NORMAL_TEXT = 4.5;

  test.each(semanticColorKeys)(
    "light.%s meets WCAG AA (>= 4.5:1) against surface, background, and white text",
    (colorKey) => {
      const color = lightColors[colorKey];
      expect(color).toBeDefined();

      expect(contrastRatio(color, lightColors.surface)).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_TEXT,
      );
      expect(
        contrastRatio(color, lightColors.background),
      ).toBeGreaterThanOrEqual(WCAG_AA_NORMAL_TEXT);
      expect(contrastRatio(color, "#ffffff")).toBeGreaterThanOrEqual(
        WCAG_AA_NORMAL_TEXT,
      );
    },
  );
});

describe("vuetify default theme", () => {
  it("defaults to the system theme", () => {
    const vuetify = createVuetify();
    expect(vuetify.theme.isSystem.value).toBe(true);
  });
});
