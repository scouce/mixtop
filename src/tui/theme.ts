// src/tui/theme.ts — tokens de diseño (doc 12 en Box): estética "consola de hardware de estudio"
export const C = {
  bg: "#0c0e12", panel: "#12151c", panel2: "#171b24", line: "#2a3040", lineHi: "#3d465c",
  txt: "#c8d0dc", dim: "#5b6472", amber: "#ffb000", green: "#39d98a", red: "#ff4d4d",
  cyan: "#35c4dc", violet: "#b48cff", gray: "#9ca3af", pink: "#ec4899", orange: "#f59e0b",
} as const;

export const DEV_COLOR: Record<string, string> = {
  zoom: C.gray, pch: C.pink, te: C.cyan, aux: C.cyan, bt: "#6366f1",
  mix: C.violet, fx: C.cyan, hdmi: C.green, spdif: C.orange, master: C.red, midi: "#c084fc",
};

/** color del medidor según nivel dB */
export function levelColor(db: number): string {
  if (db > -6) return C.red;
  if (db > -18) return C.amber;
  return C.green;
}

export function dbToFrac(db: number, min = -60): number {
  const f = (db - min) / (0 - min);
  return Math.max(0, Math.min(1, f));
}
