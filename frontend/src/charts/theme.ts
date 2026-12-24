/** The theme's values a chart needs, read from the page because ECharts can't use CSS variables. */
export interface ChartTokens {
  /** The theme's text face, so chart labels match the page. */
  font: string;
  ink: string;
  inkMuted: string;
  rule: string;
  /** Your own line or bar. */
  main: string;
  /** What it is compared with: an index, the part held through funds. */
  compare: string;
  gain: string;
  loss: string;
  surfaceRaised: string;
  /** Six series for a mix, in order. */
  palette: string[];
  areaFrom: string;
  areaTo: string;
}

let probe: CanvasRenderingContext2D | null = null;

/** ECharts reads hex and rgba only. Themes also write oklch() and color-mix(), so paint one pixel and read it. */
function plain(colour: string): string {
  if (!colour || /^#|^rgba?\(\s*[\d.]+\s*,/.test(colour)) return colour;
  if (!probe) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    probe = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!probe) return colour;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = colour;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${Math.round((a / 255) * 100) / 100})`;
}

export function readChartTokens(): ChartTokens {
  const styles = getComputedStyle(document.documentElement);
  const value = (role: string) => styles.getPropertyValue(`--cv-${role}`).trim();
  const get = (role: string) => plain(value(role));
  return {
    font: value("font-text") || "sans-serif",
    ink: get("ink"),
    inkMuted: get("ink-muted"),
    rule: get("rule"),
    main: get("chart-main"),
    compare: get("chart-compare"),
    gain: get("gain"),
    loss: get("loss"),
    surfaceRaised: get("surface-raised"),
    palette: [1, 2, 3, 4, 5, 6].map((n) => get(`chart-${n}`)),
    areaFrom: get("chart-area-from"),
    areaTo: get("chart-area-to"),
  };
}
