/**
 * The one door into `@r4/console-ui` (packages/r4-console-ui), and through
 * it into the core. Every module of this app imports the shared package
 * from here, never by its own relative path. The shared package has no
 * workspace link yet; vite.config.ts dedupes React so both packages use
 * this package's copy.
 */

export * from "../../r4-console-ui/src/index";
export * from "../../r4-console-ui/src/core";
