// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { beforeEach, describe, expect, mock, test } from "bun:test";

const gatewayFetchMock = mock(async (_path: string): Promise<Response> => new Response("{}"));
mock.module("./gateway", () => ({ gatewayFetch: gatewayFetchMock }));

const { fetchProjectKnowledgeGraph } = await import("./knowledge");
const { HttpFailure, describeFailure, serverDetail } = await import("./format");

const NGINX_502 = "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>";

async function failureOf(response: Response): Promise<InstanceType<typeof HttpFailure>> {
  gatewayFetchMock.mockImplementationOnce(async () => response);
  try {
    await fetchProjectKnowledgeGraph("project-alpha");
  } catch (error) {
    return error as InstanceType<typeof HttpFailure>;
  }
  throw new Error("the request did not fail");
}

beforeEach(() => gatewayFetchMock.mockClear());

describe("knowledge graph request failures", () => {
  test("a proxy's HTML error page is not carried: the status is", async () => {
    const failure = await failureOf(new Response(NGINX_502, { status: 502 }));

    expect(failure).toBeInstanceOf(HttpFailure);
    expect(failure.status).toBe(502);
    expect(failure.message).toBe("HTTP 502");
    expect(failure.message).not.toContain("<");
    expect(describeFailure("The knowledge graph could not be loaded", failure)).toEqual({
      sentence: "The knowledge graph could not be loaded: the server is unreachable (502).",
      detail: "",
    });
  });

  test("the detail of a JSON answer is kept as the server said it", async () => {
    const failure = await failureOf(new Response(
      JSON.stringify({ detail: "project not found" }), { status: 404 },
    ));

    expect(failure.status).toBe(404);
    expect(failure.message).toBe("project not found");
  });

  test("serverDetail reads JSON detail, plain text, and drops markup", () => {
    expect(serverDetail('{"detail":"upstream unavailable"}')).toBe("upstream unavailable");
    expect(serverDetail("try later")).toBe("try later");
    expect(serverDetail(NGINX_502)).toBe("");
    expect(serverDetail('{"detail":"<b>x</b>"}')).toBe("");
    expect(serverDetail("")).toBe("");
  });

  test("a good answer is returned as served", async () => {
    gatewayFetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ nodes: [], edges: [] })));
    expect(await fetchProjectKnowledgeGraph("p/1")).toEqual({ nodes: [], edges: [] });
    expect(gatewayFetchMock.mock.calls[0][0]).toBe("/gw/knowledge/graph?project_id=p%2F1");
  });
});
