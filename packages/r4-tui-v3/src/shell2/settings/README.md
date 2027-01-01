# settings: accessibility of the console

Lane UX-S7 of the console overhaul plan, started 2026-11-27. Plan section 1, rule 7: shape plus word, never colour alone; reduced motion, `NO_COLOR` and a plain linear mode exist.

| Setting | Switch | Environment | Effect |
|---|---|---|---|
| plain | `--plain` | `R4_TUI_PLAIN=1` | plain mode (`../plain/`), implies reduced motion |
| no colour | `--no-color` | `NO_COLOR` (any non-empty value) | the Thread rows carry attributes only; implies ASCII |
| ASCII | `--ascii` | `R4_TUI_ASCII=1` | the state set `* ? + x ! # o`; since 2026-12-25 also every mark, separator, arrow and line the console draws (the core's `render/ascii.ts`, applied where a row is painted: `../thread/styles.ts`, `../composer/composer.tsx`, `../plain/`). Code, links, quotes and prose stay as written |
| reduced motion | `--reduced-motion` | `R4_TUI_REDUCED_MOTION=1` | the static `●` (`*` in ASCII) in place of the spinner |
| mouse off | `--no-mouse` | `R4_TUI_MOUSE=off` | the renderer does not take the mouse: native selection works |

`r4 console` passes the switches on (`r4/src/r4/_cli/console.py` `A11Y_FLAGS`); the variables reach the TUI through the environment. A switch only turns a setting on (or the mouse off). The settings apply to shell2 and plain mode; the classic shell ignores them.

## Files

| File | Content |
|---|---|
| `types.ts` | `A11ySettings`, `DEFAULT_A11Y`, the switch and variable names |
| `a11y.ts` | `resolveA11y(argv, env)` (pure) |
| `active.ts` | The settings of this process: `startShell2` sets them; `../thread/styles.ts` (colour), `../state/screen.ts`, `../state/sessions.ts` and `../tasks/controller.ts` (glyph options) and `../tasks/side-screen.ts` (the verb menu's pointer) read them; since the wave-4 join (2026-11-27) also `../pages/controller.ts` (the picker's state glyphs), `../viewers/controller.ts` (the viewer's glyph options) and, through `failedMark()`, the failed rows of `/status`, the run form and the command output |
| `glyph-width.ts` | The glyph-width check: every glyph one terminal cell, the ASCII set ASCII; `logoGlyphs()` and `blockLogoFits()` for the R4 logo of the idle welcome (2026-12-04) |

The R4 logo honours the settings: ASCII (and no colour, which implies it) draws the ASCII twin; no colour keeps the logo bold without its accent colour; plain mode prints one start line and no art. A CJK terminal that draws `█` two cells wide needs `--ascii`: the console cannot measure the terminal at run time (`packages/r4-console-core/src/render/README.md`, "The R4 logo").

## Not here yet

- A saved `mouse: off` and the rest as settings: there is no store for them; they are switches and variables, read once at start. *2026-12-24 (parity wave, lane pages): the Settings page now lists each of them with its current value (`discovery.ts` `optionOn`, `prefs.ts`) and what to start the console with; the Mouse row flips the running console's mouse (as Ctrl+Alt+M), which is not saved.*
- Under no colour the composer (`composer/composer.tsx`) and the frame background (`layout.tsx`) still use the theme palette.
- The glyph-width check runs in a terminal emulator (`@xterm/headless`, `tests/shell2-a11y/glyph-width.test.ts`), not a real PTY.

Tests: `bun test tests/shell2-a11y`; plain mode in a PTY: `R4_PTY_LIVE=1 R4_TUI_BACKEND=offline bun test tests/pty-live/journeys-shell2.test.ts`.
