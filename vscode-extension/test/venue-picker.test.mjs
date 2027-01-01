// Review 2026-12-30 (vscode-bridge-rubric-22): where a new chat runs. Only
// the places that work are offered, in the researcher's words; the console's
// internal texts (plan ids, "frontend", "Slurm miniature") are not shown.
import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleHost, stub } from "./host-bundle.mjs";

const venues = bundleHost("src/bridge/venue-choices.ts");
const { venuePickerOptions } = bundleHost("../packages/r4-tui-v3/src/lib/session-filters.ts");

const INTERNAL = /WP-|loop-jobs-only|Slurm miniature|frontend|journal|cluster:/i;

test("with the server unavailable only this computer is usable: there is nothing to ask", () => {
  const usable = venues.usableVenues(venuePickerOptions(false, "session journal did not answer"));
  assert.deepEqual(usable.map((o) => o.choice), ["local"]);
});

test("with the server available: two places, in plain words, never the cluster row", () => {
  const rows = venues.venueRows(venuePickerOptions(true, ""));
  assert.deepEqual(rows.map((r) => [r.choice, r.label]), [["local", "This computer"], ["frontend", "R4 server"]]);
  assert.match(rows[0].detail, /Stops when VS Code or r4 closes/);
  assert.match(rows[1].detail, /Keeps running after you disconnect/);
  for (const row of rows) assert.ok(!INTERNAL.test(`${row.label} ${row.detail}`), row.label);
  assert.equal(venues.VENUE_PICK_TITLE, "Where should this chat run?");
});

test("why the server is not offered is said without the bridge's terms", () => {
  for (const reason of ["session journal did not answer", "no gateway", "not logged in", "", "runtime loop-jobs-only (WP-05 r2)"]) {
    const text = venues.serverUnavailableNotice(reason);
    assert.match(text, /^This chat runs on this computer: chats on the R4 server are unavailable right now \(/);
    assert.ok(!/WP-|journal|loop-jobs|frontend/i.test(text), text);
  }
  assert.match(venues.serverUnavailableNotice("not logged in"), /you are not signed in to an R4 server/);
});

test("the quick pick shows those rows under the plain title and returns the choice", async () => {
  const asked = [];
  stub.window.showQuickPick = async (items, options) => { asked.push({ items, options }); return items[1]; };
  const picker = bundleHost("src/bridge/source-picker.ts");
  const choice = await picker.pickVenue(venuePickerOptions(true, ""));
  assert.equal(choice, "frontend");
  assert.equal(asked[0].options.title, "Where should this chat run?");
  assert.deepEqual(asked[0].items.map((i) => i.label), ["This computer", "R4 server"]);
});
