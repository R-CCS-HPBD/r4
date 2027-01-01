/**
 * A video plays and seeks in the built console, under the policy the product
 * serves (gap rows D-79 and D-80). Nothing here skips: a browser without the
 * codec fails the play test.
 */

import { expect, test, type Page } from "@playwright/test";
import { CLIP_SECONDS } from "./clip";
import {
  BUCKET, CLIP_MIDDLE, COPY_KEY, logIn, REPLACEMENT_NAMES, SOURCE_KEY, startEdge, type Edge, type EdgeOptions,
} from "./edge";

let edge: Edge;

test.afterEach(() => edge?.close());

/** Start the edge and open the review of the clip; returns the page's policy. */
async function openReview(page: Page, options: EdgeOptions = {}): Promise<string> {
  edge = await startEdge(options);
  // A page of the console is shown to a signed-in person only.
  await logIn(page.context(), edge);
  const query = new URLSearchParams({ bucket: BUCKET, key: SOURCE_KEY, execution_id: "exec-1" });
  const answer = await page.goto(`${edge.url}/app/media/review?${query}`);
  return answer?.headers()["content-security-policy"] ?? "";
}

/** The picture on screen: its colour and the place of the white square. */
function picture(page: Page): Promise<string> {
  return page.evaluate(() => {
    const video = document.querySelector("video");
    if (video === null) return `no video: ${document.querySelector("[role=alert]")?.textContent}`;
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const context = canvas.getContext("2d")!;
    context.drawImage(video, 0, 0);
    const [red, , blue] = context.getImageData(80, 10, 1, 1).data;
    const row = context.getImageData(0, 60, 160, 1).data;
    const square = Array.from({ length: 160 }, (_, x) => row[4 * x + 1]).findIndex((g) => g > 200);
    return `${red > 200 ? "red" : blue > 200 ? "blue" : "blank"} ${square}`;
  });
}

async function play(page: Page, timeout: number) {
  await expect.poll(() => picture(page), { message: "first picture", timeout }).toMatch(/^red/);
  const first = await picture(page);
  await page.locator("video").press("Space");
  await expect.poll(() => picture(page), { message: "the picture moves", timeout })
    .not.toBe(first);
}

function seekTo(page: Page, seconds: number) {
  return page.locator("video").evaluate((video: HTMLVideoElement, to) => {
    video.currentTime = to;
  }, seconds);
}

/** Play from the start, then seek into the blue half with a range of its own. */
async function playAndSeek(page: Page, policy: string, timeout = 10_000) {
  // Without media-src, default-src 'self' would still let this clip play.
  expect(policy, "the policy names media-src").toContain("media-src 'self';");
  await play(page, timeout);
  const before = edge.downloads.length;
  await seekTo(page, CLIP_SECONDS - 4);
  const ranges = () => edge.downloads.slice(before)
    .filter(({ start, status }) => status === 206 && start > CLIP_MIDDLE).length;
  await expect.poll(ranges, { message: "a 206 for the new position", timeout }).toBeGreaterThan(0);
  await expect.poll(() => picture(page), { message: "picture there", timeout }).toMatch(/^blue/);
  const asked = new Set(edge.downloads.map(({ disposition }) => disposition));
  expect(asked, "the player asks for an inline answer").toEqual(new Set(["inline"]));
}

test("an uploaded original plays and seeks from the same origin", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(new URL(request.url()).origin));
  await playAndSeek(page, await openReview(page));
  expect(new Set(requested)).toEqual(new Set([edge.url]));
});

test("a verified copy plays when the browser cannot play the source", async ({ page }) => {
  const policy = await openReview(page, { copyOnly: true });
  await expect(page.locator("video")).toHaveAttribute("src", /\/playback\/clip\.webm\?/);
  await playAndSeek(page, policy);
});

// The browser may show the new object, or fail on it before the seek ends.
const PLAYED: [string, EdgeOptions][] = [
  ["original", {}],
  ["original that has a copy", { spareCopy: true }],
  ["copy", { copyOnly: true }],
];
for (const [played, options] of PLAYED) {
  for (const content of REPLACEMENT_NAMES) {
    test(`${content} in place of the ${played} stops the review`, async ({ page }) => {
      await openReview(page, options);
      await play(page, 10_000);
      edge.replaceObject(content);
      await seekTo(page, CLIP_SECONDS - 4);
      await expect(page.getByRole("alert")).toContainText("replaced while you reviewed it");
      await expect(page.locator("video")).toHaveCount(0);
    });
  }
}

test("a review is saved once; a second save says it exists", async ({ page }) => {
  // The key holds the time of the save: the same time asks for the same key.
  await page.clock.setFixedTime(new Date("2026-12-24T09:00:00Z"));
  await openReview(page);
  await expect(page.locator("video")).toBeVisible();
  await page.getByLabel("Review notes").fill("The square moves.");
  await page.getByRole("button", { name: "Save review to server" }).click();
  await expect(page.getByText("Review saved on the server.")).toBeVisible();
  const [[key, record]] = [...edge.reviews];
  expect(key).toBe("reviews/exec-1/web/2026-12-24T09:00:00.000Z.jsonl");
  expect(JSON.parse(record)).toMatchObject({
    note: "The square moves.", key: SOURCE_KEY, etag: "v1", server_attested: true,
  });

  await page.reload();
  await expect(page.locator("video")).toBeVisible();
  await page.getByRole("button", { name: "Save review to server" }).click();
  await expect(page.getByText("Review already saved on the server")).toBeVisible();
  expect([...edge.reviews.values()]).toEqual([record]);
});

for (const [refuse, status] of [
  ["project_not_member", 403],
  ["media.membership_mode_required", 503],
] as const) {
  test(`the refusal ${refuse} is shown`, async ({ page }) => {
    await openReview(page, { refuse });
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(`HTTP ${status}`);
    await expect(alert).toContainText(refuse);
    await expect(page.locator("video")).toHaveCount(0);
    expect(edge.downloads).toEqual([]);
  });
}

test("the edge of this test refuses what the server would not answer", async ({ request }) => {
  edge = await startEdge({ spareCopy: true });
  const status = async (path: string) => (await request.head(`${edge.url}/gw/${path}`)).status();
  expect(await status(`files/download/${COPY_KEY}?bucket=${BUCKET}`)).toBe(200);
  expect(await status(`files/download/${COPY_KEY}?bucket=other`)).toBe(404);
  expect(await status(`files/download/${COPY_KEY}`)).toBe(404);
  expect(await status(`files/download/runs/other.webm?bucket=${BUCKET}`)).toBe(404);
  expect(await status(`media/playable?key=${SOURCE_KEY}`)).toBe(404);
  const other = await request.get(`${edge.url}/gw/media/playable?bucket=${BUCKET}&key=${COPY_KEY}`);
  expect(await other.json()).toMatchObject({ playable: false, reason_code: "source_unavailable" });

  const form = { bucket: BUCKET, key: "reviews/a.jsonl", purpose: "reviews", create_only: "true" };
  const file = { name: "a.jsonl", mimeType: "application/x-ndjson", buffer: Buffer.from("{}") };
  const save = async (change: Partial<typeof form>) =>
    (await request.post(`${edge.url}/gw/files/upload`, { multipart: { ...form, ...change, file } })).status();
  expect(await save({ bucket: "other" })).toBe(403);
  expect(await save({ purpose: "uploads" })).toBe(422);
  expect(await save({ create_only: "false" })).toBe(422);
  expect(edge.reviews.size).toBe(0);
  expect(await save({})).toBe(201);
});

// The play test itself must fail when what it guards is gone.
const BROKEN: [string, EdgeOptions, RegExp][] = [
  ["media-src is removed", { policy: (csp) => csp.replace(/media-src [^;]*;/, "") }, /names media-src/],
  ["media-src forbids the clip", {
    policy: (csp) => csp.replace("media-src 'self';", "media-src 'none'; media-src 'self';"),
  }, /failed to load or decode/],
  ["the server ignores Range", { ignoreRange: true }, /a 206 for the new position/],
  ["the browser lacks the codec", { unknownCodec: true }, /failed to load or decode/],
];
for (const [what, options, reason] of BROKEN) {
  test(`the play test fails when ${what}`, async ({ page }) => {
    const policy = await openReview(page, options);
    await expect(playAndSeek(page, policy, 3_000)).rejects.toThrow(reason);
  });
}
