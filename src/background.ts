// Background service worker — message bridge + API fetch proxy.
//
// Content scripts CANNOT fetch third-party APIs: the page's Content-Security-Policy
// (Wikipedia's connect-src list) blocks every cross-origin request before it leaves
// the tab, regardless of host_permissions. The background worker runs under the
// extension's own CSP, so all third-party fetches are proxied through here.

const apiControllers = new Map<string, AbortController>();
const API_FETCH_TIMEOUT_MS = 30000;

browser.runtime.onMessage.addListener((message: unknown) => {
  const m = message as Record<string, unknown>;
  const type = m?.type;

  if (type === "getWikiVariant") {
    return browser.tabs.query({ active: true, currentWindow: true }).then((tabs) => {
      const tab = tabs[0];
      if (tab?.id) {
        return browser.tabs.sendMessage(tab.id, { type: "getWikiVariant" });
      }
      return { variant: "generic" };
    });
  }

  if (type === "apiFetch") {
    const id = String(m.id ?? "");
    const url = String(m.url ?? "");
    const options = (m.options ?? {}) as RequestInit;
    const controller = new AbortController();
    apiControllers.set(id, controller);
    const timeout = setTimeout(() => controller.abort(), API_FETCH_TIMEOUT_MS);
    return (async () => {
      try {
        const res = await fetch(url, { ...options, signal: controller.signal });
        const headers: Record<string, string> = {};
        res.headers.forEach((value, key) => { headers[key] = value; });
        const body = await res.text();
        return { ok: res.ok, status: res.status, statusText: res.statusText, headers, body };
      } catch (e) {
        return { ok: false, status: 0, statusText: e instanceof Error ? e.message : String(e), headers: {}, body: "" };
      } finally {
        clearTimeout(timeout);
        apiControllers.delete(id);
      }
    })();
  }

  if (type === "apiAbort") {
    apiControllers.get(String(m.id ?? ""))?.abort();
    return undefined;
  }

  return undefined;
});
