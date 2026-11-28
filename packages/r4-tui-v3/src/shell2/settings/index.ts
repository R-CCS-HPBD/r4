/** The accessibility settings of shell2 (lane UX-S7). */

export { A11Y_ENV, A11Y_FLAGS, type A11ySettings, DEFAULT_A11Y } from "./types";
export { envOn, resolveA11y } from "./a11y";
export { activeA11y, activeGlyphOptions, glyphOptionsOf, setActiveA11y } from "./active";
export { consoleGlyphs, nonAscii, wideGlyphs } from "./glyph-width";
