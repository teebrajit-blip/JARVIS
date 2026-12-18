// Renderer palette. One place for the colours shared by surfaces, overlays and
// the viewport chrome. Values mirror apps/desktop/src/styles/theme.css.
export const PALETTE = {
  background: 0x06080d,
  surface: 0x93a9dc,
  surfaceSelected: 0xb3c4ff,
  surfaceEmissive: 0x26365f,
  edge: 0x7c9cff,
  edgeSelected: 0xc3a6ff,
  vertex: 0xdbe4ff,
  vertexSelected: 0xffffff,
  diagonal: 0xfbbf24,
  section: 0xff8a5c,
  gridMajor: 0x2a3348,
  gridMinor: 0x161d2b,
  axisX: 0x8a5a5a,
  axisY: 0x5a8a63,
  axisZ: 0x5a6a9a,
} as const;
