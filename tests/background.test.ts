import { describe, it, expect, vi, beforeEach } from "vitest";

const mockTabsQuery = vi.fn();
const mockTabsSendMessage = vi.fn();
let addListenerCallback: ((message: any) => any) | null = null;

const mockBrowser = {
  tabs: {
    query: mockTabsQuery,
    sendMessage: mockTabsSendMessage,
  },
  runtime: {
    onMessage: {
      addListener: vi.fn((cb: any) => { addListenerCallback = cb; }),
    },
  },
} as any;

vi.stubGlobal("browser", mockBrowser);

describe("background service worker", () => {
  it("registers onMessage listener on import", async () => {
    await import("../src/background");
    expect(mockBrowser.runtime.onMessage.addListener).toHaveBeenCalled();
    expect(addListenerCallback).toBeTruthy();
  });

  it("getWikiVariant returns generic when no tabs", async () => {
    mockTabsQuery.mockResolvedValue([]);
    const result = await addListenerCallback!({ type: "getWikiVariant" });
    expect(result).toEqual({ variant: "generic" });
  });

  it("getWikiVariant returns variant from active tab", async () => {
    const tabId = 42;
    mockTabsQuery.mockResolvedValue([{ id: tabId }]);
    mockTabsSendMessage.mockResolvedValue({ variant: "wikipedia" });
    const result = await addListenerCallback!({ type: "getWikiVariant" });
    expect(result).toEqual({ variant: "wikipedia" });
    expect(mockTabsSendMessage).toHaveBeenCalledWith(tabId, { type: "getWikiVariant" });
  });

  it("ignores unknown message types", () => {
    const result = addListenerCallback!({ type: "unknown" });
    expect(result).toBeUndefined();
  });

  it("handles tab without id gracefully", async () => {
    mockTabsQuery.mockResolvedValue([{ id: undefined }]);
    const result = await addListenerCallback!({ type: "getWikiVariant" });
    expect(result).toEqual({ variant: "generic" });
  });

  it("handles tabs query rejection gracefully", async () => {
    mockTabsQuery.mockRejectedValue(new Error("permission denied"));
    await expect(addListenerCallback!({ type: "getWikiVariant" })).rejects.toThrow("permission denied");
  });
});

describe("apiFetch proxy", () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    mockFetch.mockReset();
    globalThis.fetch = mockFetch;
  });

  it("fetches from the background and returns a serializable response", async () => {
    mockFetch.mockResolvedValue(new Response("{\"ok\":true}", { status: 200, headers: { "Retry-After": "5" } }));
    const result = await addListenerCallback!({
      type: "apiFetch", id: "r1", url: "https://api.crossref.org/works/10.1000/x", options: {},
    });
    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.crossref.org/works/10.1000/x",
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(result.body).toBe('{"ok":true}');
    expect(result.headers["retry-after"]).toBe("5");
  });

  it("returns status 0 on network failure", async () => {
    mockFetch.mockRejectedValue(new Error("network down"));
    const result = await addListenerCallback!({ type: "apiFetch", id: "r2", url: "https://api.example.org/x", options: {} });
    expect(result).toMatchObject({ ok: false, status: 0 });
    expect(result.statusText).toContain("network down");
  });

  it("aborts a pending request by id", async () => {
    mockFetch.mockImplementation((_url: string, opts: { signal?: AbortSignal }) => {
      return new Promise((_resolve, reject) => {
        opts.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    });
    const promise = addListenerCallback!({ type: "apiFetch", id: "r3", url: "https://api.example.org/x", options: {} });
    await new Promise(r => setTimeout(r, 0)); // let the handler register the controller
    const abortResult = addListenerCallback!({ type: "apiAbort", id: "r3" });
    expect(abortResult).toBeUndefined();
    const result = await promise;
    expect(result).toMatchObject({ ok: false, status: 0 });
  });
});
