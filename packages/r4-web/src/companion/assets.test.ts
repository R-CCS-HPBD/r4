// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { fetchAssetSnapshot } from "./assets";
import { describeFailure } from "./format";

const gatewayFetchMock = mock(async (_path: string, _init?: RequestInit) => new Response("{}"));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

beforeEach(() => {
  gatewayFetchMock.mockClear();
});

describe("a failed read of the assets", () => {
  test("a proxy's error page: the status, and nothing for the Details (no route name)", async () => {
    gatewayFetchMock.mockImplementationOnce(async () => new Response(
      "<html><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>",
      { status: 502, statusText: "Bad Gateway", headers: { "Content-Type": "text/html" } },
    ));
    const cause = await fetchAssetSnapshot().catch((error: unknown) => error);
    expect(cause).toMatchObject({ status: 502 });
    expect((cause as Error).message).not.toContain("/gw/");
    expect(describeFailure("The assets could not be loaded", cause)).toEqual({
      sentence: "The assets could not be loaded: the server is unreachable (502).",
      detail: "",
    });
  });

  test("the server's own words are the Details", async () => {
    gatewayFetchMock.mockImplementationOnce(async () => new Response(
      JSON.stringify({ detail: "asset registry is rebuilding" }),
      { status: 503, headers: { "Content-Type": "application/json" } },
    ));
    const cause = await fetchAssetSnapshot().catch((error: unknown) => error);
    expect(describeFailure("The assets could not be loaded", cause)).toEqual({
      sentence: "The assets could not be loaded: the server is unreachable (503).",
      detail: "asset registry is rebuilding",
    });
  });
});
