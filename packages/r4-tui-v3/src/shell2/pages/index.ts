/** The pages of shell2 (lane UX-S6a): the generic picker, Library,
 * Compute, "run workflow", Settings, Models, Projects, `/status`, `/log`.
 * The seam is `./types`; the shell holds them through `./controller`. */

export * from "./types";
export { type DocPage, type OpenPage, type PagesHost, type PagesOptions, type PickerPage, PagesController, cleanItem } from "./controller";
