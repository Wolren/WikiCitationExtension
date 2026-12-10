import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  fetchCrossref, searchCrossrefByTitle,
  fetchOpenAlex, fetchNCBISummary, searchNCBIPmid, searchNCBIPmc,
  fetchArXiv, fetchOpenLibrary, fetchSemanticScholar,
  headUrl, checkWayback, saveWayback, fetchEditToken, editPage,
  fetchDataCite, fetchUnpaywall, _clearMemoryCache,
} from "../src/lib/api";

const mockFetch = vi.fn();

beforeEach(() => {
  mockFetch.mockReset();
  globalThis.fetch = mockFetch;
  _clearMemoryCache();
});

function mockOkResponse(data: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(typeof data === "string" ? data : JSON.stringify(data)),
  } as Response);
}

function mockErrorResponse(status = 404) {
  return Promise.resolve({
    ok: false,
    status,
    json: () => Promise.resolve(null),
    text: () => Promise.resolve(""),
  } as Response);
}

describe("fetchCrossref", () => {
  it("returns null for invalid DOI", async () => {
    const result = await fetchCrossref("not-a-doi");
    expect(result).toBeNull();
  });

  it("fetches and returns work", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ message: { DOI: "10.1000/cr1", title: ["Test"] } }));
    const result = await fetchCrossref("10.1000/cr1");
    expect(result?.title?.[0]).toBe("Test");
  });

  it("returns null on HTTP error", async () => {
    mockFetch.mockResolvedValueOnce(mockErrorResponse());
    const result = await fetchCrossref("10.1000/cr2");
    expect(result).toBeNull();
  });
});

describe("searchCrossrefByTitle", () => {
  it("returns DOI from search", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ message: { items: [{ DOI: "10.1000/cr_search1" }] } }));
    const result = await searchCrossrefByTitle("Test Article");
    expect(result).toBe("10.1000/cr_search1");
  });

  it("returns null when no results", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ message: { items: [] } }));
    const result = await searchCrossrefByTitle("Nonexistent");
    expect(result).toBeNull();
  });
});

describe("fetchOpenAlex", () => {
  it("fetches OpenAlex work", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ id: "W123", ids: { wikidata: "https://www.wikidata.org/wiki/Q42" } }));
    const result = await fetchOpenAlex("10.1000/oa_1");
    expect(result!.ids!.wikidata!).toContain("Q42");
  });

  it("returns null for invalid DOI", async () => {
    const result = await fetchOpenAlex("not-a-doi");
    expect(result).toBeNull();
  });
});

describe("fetchNCBISummary", () => {
  it("fetches NCBI article", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ result: { "12345": { uid: "12345", title: "Test", source: "J Test" } } }));
    const result = await fetchNCBISummary("12345");
    expect(result?.title).toBe("Test");
    expect(result?.source).toBe("J Test");
  });

  it("returns null when no result", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({}));
    const result = await fetchNCBISummary("99999");
    expect(result).toBeNull();
  });
});

describe("searchNCBIPmid", () => {
  it("returns PMID for DOI", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ esearchresult: { idlist: ["12345"] } }));
    const result = await searchNCBIPmid("10.1000/pmid1");
    expect(result).toBe("12345");
  });

  it("returns null for invalid DOI", async () => {
    const result = await searchNCBIPmid("not-a-doi");
    expect(result).toBeNull();
  });

  it("returns null when no results", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ esearchresult: { idlist: [] } }));
    const result = await searchNCBIPmid("10.1000/pmid2");
    expect(result).toBeNull();
  });
});

describe("searchNCBIPmc", () => {
  it("returns PMC ID for PMID", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ esearchresult: { idlist: ["PMC12345"] } }));
    const result = await searchNCBIPmc("12345");
    expect(result).toBe("PMC12345");
  });
});

describe("fetchArXiv", () => {
  it("parses arXiv XML response", async () => {
    const xml = `<?xml version="1.0"?>
<feed>
  <entry>
    <id>http://arxiv.org/abs/1234.5678</id>
    <title>Test Article Title</title>
    <summary>A summary here.</summary>
    <published>2024-03-15T00:00:00Z</published>
    <arxiv:doi>10.1234/test</arxiv:doi>
    <author><name>John Smith</name></author>
  </entry>
</feed>`;
    mockFetch.mockResolvedValueOnce(mockOkResponse(xml));
    const result = await fetchArXiv("1234.5678");
    expect(result?.title).toBe("Test Article Title");
    expect(result?.doi).toBe("10.1234/test");
    expect(result?.published).toBe("2024-03-15T00:00:00Z");
  });

  it("returns null on fetch failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Network error"));
    const result = await fetchArXiv("1234.5679");
    expect(result).toBeNull();
  });
});

describe("fetchOpenLibrary", () => {
  it("fetches book by ISBN", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ title: "Test Book", publishers: ["Acme"] }));
    const result = await fetchOpenLibrary("9780306406157");
    expect(result?.title).toBe("Test Book");
    expect(result?.publishers?.[0]).toBe("Acme");
  });
});

describe("fetchSemanticScholar", () => {
  it("fetches paper by DOI", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ externalIds: { CorpusId: "12345" }, citationCount: 10 }));
    const result = await fetchSemanticScholar("10.1000/s2_1");
    expect(result?.externalIds?.CorpusId).toBe("12345");
  });

  it("returns null for invalid DOI", async () => {
    const result = await fetchSemanticScholar("not-a-doi");
    expect(result).toBeNull();
  });
});

describe("headUrl", () => {
  it("returns status code", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse(null));
    const result = await headUrl("http://example.com/head1");
    expect(result).toBe(200);
  });

  it("returns null on network failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("fail"));
    const result = await headUrl("http://example.com/head2");
    expect(result).toBeNull();
  });
});

describe("checkWayback", () => {
  it("returns Wayback response", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({
      archived_snapshots: { closest: { url: "https://web.archive.org/web/1/http://example.com", timestamp: "20240101000000", status: "200" } }
    }));
    const result = await checkWayback("http://example.com/wb1");
    expect(result?.archived_snapshots?.closest?.status).toBe("200");
  });
});

describe("saveWayback", () => {
  it("returns true on success", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse(null));
    const result = await saveWayback("http://example.com/save1");
    expect(result).toBe(true);
  });

  it("returns true on 429 rate limit", async () => {
    mockFetch.mockResolvedValueOnce(Promise.resolve({
      ok: false,
      status: 429,
      headers: new Headers(),
      json: () => Promise.resolve({}),
      text: () => Promise.resolve(""),
    } as Response));
    const result = await saveWayback("http://example.com/save2");
    expect(result).toBe(true);
  });

  it("returns false on network failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("fail"));
    const result = await saveWayback("http://example.com/save3");
    expect(result).toBe(false);
  });
});

describe("fetchDataCite", () => {
  it("unwraps the JSON:API envelope into flat metadata", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({
      data: {
        id: "10.5281/zenodo.123",
        type: "dois",
        attributes: {
          doi: "10.5281/zenodo.123",
          titles: [{ title: "DataCite Test" }],
          publisher: "Zenodo",
          publicationYear: 2024,
          dates: [{ date: "2024-03-15", dateType: "Issued" }],
          creators: [{ givenName: "Jane", familyName: "Doe" }],
          language: "en",
          types: { resourceTypeGeneral: "Dataset" },
          container: { title: "Container J", volume: "2", issue: "3", firstPage: "10", lastPage: "20", identifier: "1234-5678", identifierType: "ISSN" },
        },
      },
    }));
    const result = await fetchDataCite("10.5281/zenodo.123");
    expect(result?.title?.[0]).toBe("DataCite Test");
    expect(result?.publisher).toBe("Zenodo");
    expect(result?.publicationYear).toBe(2024);
    expect(result?.["published-online"]?.["date-parts"]?.[0]).toEqual([2024, 3, 15]);
    expect(result?.author?.[0]).toEqual({ given: "Jane", family: "Doe" });
    expect(result?.type).toBe("dataset");
    expect(result?.language).toBe("en");
    expect(result?.["container-title"]?.[0]).toBe("Container J");
    expect(result?.volume).toBe("2");
    expect(result?.page).toBe("10-20");
    expect(result?.ISSN?.[0]).toBe("1234-5678");
  });

  it("returns null for non-DataCite DOIs (404)", async () => {
    mockFetch.mockResolvedValueOnce(mockErrorResponse(404));
    const result = await fetchDataCite("10.1000/not-datacite");
    expect(result).toBeNull();
  });
});

describe("fetchUnpaywall guard", () => {
  it("skips the call without a configured email (no placeholder, no fetch)", async () => {
    const result = await fetchUnpaywall("10.1000/up1");
    expect(result).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("same-run memory cache", () => {
  it("serves the second identical fetch from memory without a second HTTP call", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ message: { DOI: "10.1000/mem1", title: ["Mem"] } }));
    const first = await fetchCrossref("10.1000/mem1");
    const second = await fetchCrossref("10.1000/mem1");
    expect(first?.title?.[0]).toBe("Mem");
    expect(second?.title?.[0]).toBe("Mem");
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("caches HEAD statuses across duplicate URLs", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse(null));
    const first = await headUrl("http://example.com/dup1");
    const second = await headUrl("http://example.com/dup1");
    expect(first).toBe(200);
    expect(second).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe("fetchEditToken", () => {
  it("returns CSRF token", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ query: { tokens: { csrtoken: "abc123\\+" } } }));
    const result = await fetchEditToken("https://en.wikipedia.org/w/api.php");
    expect(result).toBe("abc123\\+");
  });

  it("returns null on fetch failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("fail"));
    const result = await fetchEditToken("https://en.wikipedia.org/w/api.php");
    expect(result).toBeNull();
  });

  it("returns null on API error", async () => {
    mockFetch.mockResolvedValueOnce(mockErrorResponse());
    const result = await fetchEditToken("https://en.wikipedia.org/w/api.php");
    expect(result).toBeNull();
  });
});

describe("editPage", () => {
  it("saves page content via API", async () => {
    // First call: token fetch
    mockFetch.mockResolvedValueOnce(mockOkResponse({ query: { tokens: { csrtoken: "token123" } } }));
    // Second call: edit
    mockFetch.mockResolvedValueOnce(mockOkResponse({ edit: { result: "Success" } }));
    const result = await editPage("https://en.wikipedia.org/w/api.php", "Test", "new content", "test edit");
    expect(result).toBe(true);
  });

  it("returns false on token fetch failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("fail"));
    const result = await editPage("https://en.wikipedia.org/w/api.php", "Test", "content", "edit");
    expect(result).toBe(false);
  });

  it("returns false when edit fails", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ query: { tokens: { csrtoken: "token123" } } }));
    mockFetch.mockResolvedValueOnce(mockErrorResponse());
    const result = await editPage("https://en.wikipedia.org/w/api.php", "Test", "content", "edit");
    expect(result).toBe(false);
  });
});

describe("transportFetch background proxy", () => {
  const mockSendMessage = vi.fn();

  afterEach(() => {
    delete (globalThis as { browser?: unknown }).browser;
  });

  it("routes API calls through the background when runtime messaging is available", async () => {
    (globalThis as { browser?: unknown }).browser = {
      runtime: { id: "test-ext", sendMessage: mockSendMessage },
    };
    mockSendMessage.mockResolvedValue({
      ok: true, status: 200, statusText: "OK", headers: {},
      body: '{"message":{"DOI":"10.1000/px","title":["Proxied"]}}',
    });
    const result = await fetchCrossref("10.1000/px");
    expect(result?.title?.[0]).toBe("Proxied");
    expect(mockSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "apiFetch", url: expect.stringContaining("10.1000%2Fpx") })
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("treats a background failure as a failed fetch (no direct fallback in extension context)", async () => {
    (globalThis as { browser?: unknown }).browser = {
      runtime: { id: "test-ext", sendMessage: mockSendMessage },
    };
    mockSendMessage.mockResolvedValue({ ok: false, status: 0, statusText: "CSP block", headers: {}, body: "" });
    const result = await fetchCrossref("10.1000/px2");
    expect(result).toBeNull();
  });

  it("falls back to direct fetch when runtime messaging is unavailable", async () => {
    mockFetch.mockResolvedValueOnce(mockOkResponse({ message: { DOI: "10.1000/direct", title: ["Direct"] } }));
    const result = await fetchCrossref("10.1000/direct");
    expect(result?.title?.[0]).toBe("Direct");
  });
});
