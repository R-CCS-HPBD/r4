/**
 * The one door into `@r4/console-ui` (packages/r4-console-ui), and through
 * it into the core. Every module of this app imports the shared package
 * from here, never by its own relative path. The shared package has no
 * workspace link yet; vite.config.ts dedupes React so both packages use
 * this package's copy.
 */

export * from "../../r4-console-ui/src/index";
export * from "../../r4-console-ui/src/core";

// Development-only proof data is exposed through the same package fence.
export { default as rw1RichStateFixture } from "../../r4-console-core/tests/project/golden/fx-rich.state.json";
