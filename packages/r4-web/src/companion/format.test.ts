// @ts-expect-error -- the production tsconfig does not include Bun's test types.
import { describe, expect, test } from "bun:test";
import {
  HttpFailure, describeFailure, failureText, formatTime, isoTime, jobTypeWord, plainDetail,
} from "./format";
import { runIdFromAddress, runOutputsPath } from "./runLink";

const NGINX_502 = "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>";

describe("dates", () => {
  test("an ISO date reads as a local date with its zone named", () => {
    expect(formatTime("2026-12-30T03:04:05Z", "UTC")).toBe("2026-12-30 03:04 UTC");
    expect(formatTime("2026-12-30T03:04:05Z", "Asia/Tokyo")).toBe("2026-12-30 12:04 GMT+9");
    expect(formatTime("2026-12-30T23:30:00+00:00", "Asia/Tokyo")).toBe("2026-12-31 08:30 GMT+9");
    // Lines of a log keep their seconds.
    expect(formatTime("2026-12-30T03:04:05Z", "UTC", true)).toBe("2026-12-30 03:04:05 UTC");
  });

  test("epoch seconds, as a number or as digits, are a date and not a number", () => {
    expect(formatTime(1798595513, "UTC")).toBe("2026-12-30 01:51 UTC");
    expect(formatTime("1798595513", "UTC")).toBe("2026-12-30 01:51 UTC");
    expect(formatTime(1798595513000, "UTC")).toBe("2026-12-30 01:51 UTC");
    expect(isoTime(1798595513)).toBe("2026-12-30T01:51:53.000Z");
  });

  test("nothing is a dash, and what is not a date is shown as received", () => {
    for (const empty of [null, undefined, ""]) expect(formatTime(empty, "UTC")).toBe("—");
    expect(formatTime("soon", "UTC")).toBe("soon");
    expect(isoTime("soon")).toBeUndefined();
    expect(isoTime(null)).toBeUndefined();
  });
});

describe("failures", () => {
  const what = "The knowledge graph could not be loaded";

  test("each class of answer has its own reason", () => {
    const sentence = (status: number) => describeFailure(what, status).sentence;
    for (const status of [502, 503, 504]) {
      expect(sentence(status)).toBe(`${what}: the server is unreachable (${status}).`);
    }
    expect(sentence(500)).toBe(`${what}: the server reported an error (500).`);
    expect(sentence(404)).toBe(`${what}: not found (404).`);
    expect(sentence(401)).toBe(`${what}: this project refused the request (401).`);
    expect(sentence(403)).toBe(`${what}: this project refused the request (403).`);
    expect(sentence(409)).toBe(`${what}: the request was refused (409).`);
  });

  test("a proxy's HTML page never reaches the page, as sentence or as detail", () => {
    const failure = describeFailure(what, new HttpFailure(NGINX_502.slice(0, 120), 502));
    expect(failure.sentence).toBe(`${what}: the server is unreachable (502).`);
    expect(failure.detail).toBe("");
    expect(plainDetail(`  ${NGINX_502}`)).toBe("");
    expect(failureText(what, new Error(NGINX_502))).toBe(`${what}.`);
  });

  test("the server's own words are the secondary detail", () => {
    const failure = describeFailure(what, new HttpFailure("upstream unavailable", 500));
    expect(failure).toEqual({
      sentence: `${what}: the server reported an error (500).`, detail: "upstream unavailable",
    });
    expect(plainDetail("x".repeat(400))).toHaveLength(301);
  });

  test("no answer at all is a network failure", () => {
    expect(describeFailure(what, new TypeError("Failed to fetch")).sentence)
      .toBe(`${what}: the server did not answer. Check your network connection.`);
    expect(describeFailure(what, new Error("Load failed")).sentence)
      .toBe(`${what}: the server did not answer. Check your network connection.`);
  });

  test("anything else keeps the sentence plain and the cause as detail", () => {
    expect(describeFailure(what, new Error("Malformed response: invalid JSON")))
      .toEqual({ sentence: `${what}.`, detail: "Malformed response: invalid JSON" });
    expect(describeFailure(what, undefined)).toEqual({ sentence: `${what}.`, detail: "" });
    expect(failureText(what, new Error("invalid page"))).toBe(`${what}. Detail: invalid page`);
    expect(failureText(what, new HttpFailure("x request failed: 502 Bad Gateway", 502)))
      .toBe(`${what}: the server is unreachable (502).`);
  });
});

describe("job types", () => {
  test("known kinds are words; an unknown kind keeps the server's word, spaced", () => {
    expect(jobTypeWord("workflow_step")).toBe("workflow step");
    expect(jobTypeWord("source_import")).toBe("data import");
    expect(jobTypeWord("endpoint_provision")).toBe("model serving");
    expect(jobTypeWord("workflow_run")).toBe("workflow run");
    expect(jobTypeWord("analysis")).toBe("analysis");
    expect(jobTypeWord("index_build")).toBe("index build");
    expect(jobTypeWord(null)).toBe("");
  });
});

describe("the link from a job to its run", () => {
  test("the path carries the run id, and the address gives it back", () => {
    expect(runOutputsPath("wf-history-1")).toBe("/media?execution=wf-history-1");
    const path = runOutputsPath("wf id/1&x");
    expect(runIdFromAddress(path.slice(path.indexOf("?")))).toBe("wf id/1&x");
    expect(runIdFromAddress("")).toBe("");
    expect(runIdFromAddress("?project=p")).toBe("");
    expect(runIdFromAddress("?execution=%20")).toBe("");
  });
});
