/**
 * The console's version as shell2 shows it: under the R4 logo of the idle
 * welcome (`state/screen.ts`), in plain mode's start line and on the help
 * page. The same `package.json` that `--version` prints (`cli.tsx`).
 */

import pkg from "../../package.json" with { type: "json" };

export const SHELL_VERSION: string = pkg.version;
