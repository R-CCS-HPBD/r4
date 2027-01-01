// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, it, mock } from "bun:test";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => new Response(null));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const { createMediaWatch, MEDIA_CHECK_INTERVAL_MS } = await import("./mediaWatch");
type PlayedMedia = import("./mediaPlayable").PlayedMedia;

const played: PlayedMedia = { candidate: { key: "a.mp4", etag: "v1" }, url: "/gw/a.mp4" };

function stored(etag: string | null, status = 200) {
  gatewayFetchMock.mockImplementation(async () =>
    new Response(null, { status, headers: etag === null ? {} : { ETag: etag } }));
}

/** Seek once with this store and tell whether the replacement was reported. */
async function reportedAfterSeek(media = played): Promise<boolean> {
  const reported: PlayedMedia[] = [];
  await createMediaWatch((item) => { reported.push(item); }).moved(media, true);
  return reported.length > 0;
}

describe("media watch", () => {
  beforeEach(() => gatewayFetchMock.mockReset());

  it("reports a new ETag after a seek, and only then", async () => {
    stored('"v2"');
    expect(await reportedAfterSeek()).toBe(true);
    expect(gatewayFetchMock).toHaveBeenCalledWith("/gw/a.mp4", { method: "HEAD" });
    stored('"v1"');
    expect(await reportedAfterSeek()).toBe(false);
  });

  it("does not stop a review on an unclear answer", async () => {
    stored(null);
    expect(await reportedAfterSeek()).toBe(false);
    stored('"v2"', 503);
    expect(await reportedAfterSeek()).toBe(false);
    gatewayFetchMock.mockRejectedValue(new Error("offline"));
    expect(await reportedAfterSeek()).toBe(false);
  });

  it("asks nothing when the server named no ETag to compare", async () => {
    stored('"v2"');
    expect(await reportedAfterSeek({ ...played, candidate: { key: "a.mp4" } })).toBe(false);
    expect(gatewayFetchMock).not.toHaveBeenCalled();
  });

  it("checks during play at most once per interval", async () => {
    let time = 0;
    stored('"v1"');
    const watch = createMediaWatch(() => {}, () => time);
    await watch.moved(played, false);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(0);
    time = MEDIA_CHECK_INTERVAL_MS;
    await watch.moved(played, false);
    await watch.moved(played, false);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends one request at a time and checks again after the last seek", async () => {
    let answer = (_response: Response) => {};
    gatewayFetchMock.mockImplementation(() => new Promise<Response>((done) => { answer = done; }));
    const watch = createMediaWatch(() => {});
    const first = watch.moved(played, true);
    await watch.moved(played, true);
    await watch.moved(played, true);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);
    stored('"v1"');
    answer(new Response(null, { headers: { ETag: '"v1"' } }));
    await first;
    expect(gatewayFetchMock).toHaveBeenCalledTimes(2);
  });

  it("checks the latest media after queued seeks", async () => {
    const intermediate: PlayedMedia = {
      candidate: { key: "b.mp4", etag: "v2" },
      url: "/gw/b.mp4",
    };
    const latest: PlayedMedia = {
      candidate: { key: "c.mp4", etag: "v3" },
      url: "/gw/c.mp4",
    };
    const reported: PlayedMedia[] = [];
    let answer = (_response: Response) => {};
    gatewayFetchMock.mockImplementationOnce(() =>
      new Promise<Response>((done) => { answer = done; }));
    gatewayFetchMock.mockImplementationOnce(async () =>
      new Response(null, { headers: { ETag: '"v1"' } }));
    const watch = createMediaWatch((item) => { reported.push(item); });

    const first = watch.moved(played, true);
    await watch.moved(intermediate, true);
    await watch.moved(latest, true);
    expect(gatewayFetchMock).toHaveBeenCalledTimes(1);

    answer(new Response(null, { headers: { ETag: '"v1"' } }));
    await first;

    expect(gatewayFetchMock).toHaveBeenCalledTimes(2);
    expect(gatewayFetchMock).toHaveBeenNthCalledWith(2, latest.url, { method: "HEAD" });
    expect(reported).toEqual([latest]);
  });
});
