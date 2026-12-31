// Sync bridge between Public GitHub Pages and Private AIKit-World-SI-Desktop (http://127.0.0.1:8422)

export const DEFAULT_STUDIO_URL = "http://127.0.0.1:8422";

export class StudioSyncClient {
  constructor(baseUrl = DEFAULT_STUDIO_URL) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  setBaseUrl(url) {
    this.baseUrl = (url || DEFAULT_STUDIO_URL).trim().replace(/\/+$/, "");
  }

  async probe(timeoutMs = 2500) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/v1/sync/status`, { signal: ctrl.signal });
      if (!res.ok) return { online: false, error: `HTTP ${res.status}` };
      const data = await res.json();
      return { online: true, data };
    } catch (err) {
      return { online: false, error: err?.name === "AbortError" ? "Timeout" : String(err.message || err) };
    } finally {
      clearTimeout(timer);
    }
  }

  async listStories() {
    const res = await fetch(`${this.baseUrl}/v1/sync/stories`);
    if (!res.ok) throw new Error(`Studio /v1/sync/stories HTTP ${res.status}`);
    return res.json();
  }

  bundleUrl(slug) {
    return `${this.baseUrl}/v1/sync/bundle/${encodeURIComponent(slug)}`;
  }

  async importRulb(slug, bytes) {
    const res = await fetch(`${this.baseUrl}/v1/sync/import-rulb?slug=${encodeURIComponent(slug)}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: bytes,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  }

  async publishPrep(slug) {
    const res = await fetch(`${this.baseUrl}/v1/sync/publish-prep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ slug }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  }

  async scoreOnStudio(contentTypeId, text) {
    const res = await fetch(`${this.baseUrl}/v1/quality/score`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentTypeId, content: text }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json;
  }
}
