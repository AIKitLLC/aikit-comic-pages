// Pure-browser RULB1 codec:
// - Wire-compatible with AIKitLLC/rul-sqlite `rulite_store::bundle::BundleView`
// - 2-request HTTP Range reader + full-fetch fallback + IndexedDB entry cache
// - Deterministic writer with FIPS 180-4 SHA-256 via Web Crypto API

const MAGIC = new Uint8Array([0x52, 0x55, 0x4c, 0x42, 0x31, 0x00, 0x00, 0x00]); // "RULB1\0\0\0"
const TRAILER_LEN = 48; // index_sha256(32) + index_len(8 LE) + magic(8)

export const KIND = {
  Manifest: 1,
  ColumnData: 2,
  Dictionary: 3,
  VectorData: 4,
  Other: 255,
};

export function kindLabel(k) {
  switch (k) {
    case 1: return "Manifest";
    case 2: return "ColumnData";
    case 3: return "Dictionary";
    case 4: return "VectorData";
    case 255: return "Other";
    default: return `Kind(${k})`;
  }
}

export function kindFromName(name) {
  if (name === "MANIFEST" || name.endsWith("/MANIFEST") || name === "manifest.json") return KIND.Manifest;
  if (name.endsWith(".ccol") || name.endsWith(".col")) return KIND.ColumnData;
  if (name.endsWith(".dict")) return KIND.Dictionary;
  if (name.endsWith(".vec")) return KIND.VectorData;
  return KIND.Other;
}

export function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Bytes(uint8) {
  const digest = await crypto.subtle.digest("SHA-256", uint8);
  return new Uint8Array(digest);
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function readU64LE(dv, offset) {
  const lo = dv.getUint32(offset, true);
  const hi = dv.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

function writeU64LE(dv, offset, value) {
  const hi = Math.floor(value / 4294967296);
  const lo = value >>> 0;
  dv.setUint32(offset, lo, true);
  dv.setUint32(offset + 4, hi >>> 0, true);
}

function decodeTrailer(trailerBytes) {
  if (trailerBytes.length !== TRAILER_LEN) {
    throw new Error("RULB1 trailer must be 48 bytes");
  }
  if (!bytesEqual(trailerBytes.subarray(40, 48), MAGIC)) {
    throw new Error("Invalid RULB1 magic (expected RULB1\\0\\0\\0)");
  }
  const dv = new DataView(trailerBytes.buffer, trailerBytes.byteOffset, trailerBytes.byteLength);
  const indexSha = trailerBytes.slice(0, 32);
  const indexLen = readU64LE(dv, 32);
  return { indexSha, indexLen };
}

function decodeIndex(indexBytes, payloadLen) {
  if (indexBytes.length < 4) throw new Error("RULB1 corrupt index: missing count");
  const dv = new DataView(indexBytes.buffer, indexBytes.byteOffset, indexBytes.byteLength);
  const count = dv.getUint32(0, true);
  const dec = new TextDecoder();
  const entries = new Map();
  let pos = 4;
  for (let i = 0; i < count; i++) {
    if (indexBytes.length - pos < 4) throw new Error("RULB1 truncated name length");
    const nameLen = dv.getUint32(pos, true);
    pos += 4;
    const nameEnd = pos + nameLen;
    const restEnd = nameEnd + 1 + 8 + 8 + 32;
    if (restEnd > indexBytes.length) throw new Error("RULB1 truncated entry record");
    const name = dec.decode(indexBytes.subarray(pos, nameEnd));
    const kind = indexBytes[nameEnd];
    const offset = readU64LE(dv, nameEnd + 1);
    const len = readU64LE(dv, nameEnd + 9);
    const sha256 = indexBytes.slice(nameEnd + 17, restEnd);
    pos = restEnd;
    if (offset + len > payloadLen) throw new Error(`RULB1 entry out of bounds: ${name}`);
    if (entries.has(name)) throw new Error(`RULB1 duplicate entry: ${name}`);
    entries.set(name, { name, kind, offset, len, sha256, shaHex: bytesToHex(sha256) });
  }
  if (pos !== indexBytes.length) throw new Error("RULB1 trailing unparsed index bytes");
  return entries;
}

// ---------------------------------------------------------------------------
// IndexedDB cache keyed by (indexShaHex, entryName)
// ---------------------------------------------------------------------------

const IDB_NAME = "aikit-rulb-cache-v1";
const IDB_STORE = "entries";
const IDB_DRAFTS = "drafts";

function openDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in globalThis)) return resolve(null);
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      if (!db.objectStoreNames.contains(IDB_DRAFTS)) db.createObjectStore(IDB_DRAFTS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function idbGet(storeName, key) {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => resolve(null);
  });
}

async function idbPut(storeName, key, val) {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(val, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

export async function saveDraft(key, draftObj) {
  await idbPut(IDB_DRAFTS, key, draftObj);
}

export async function loadDraft(key) {
  return idbGet(IDB_DRAFTS, key);
}

// ---------------------------------------------------------------------------
// Buffer Reader (drag-drop local .rulb or Studio-pulled .rulb)
// ---------------------------------------------------------------------------

export class RulbBufferReader {
  constructor(bytes, entries, indexShaHex, totalBytes, sourceLabel) {
    this.bytes = bytes;
    this.entries = entries;
    this.indexShaHex = indexShaHex;
    this.totalBytes = totalBytes;
    this.sourceLabel = sourceLabel;
    this.mode = "buffer";
    this.rangeRequests = 0;
    this.cacheHits = 0;
    this.bytesFetched = bytes.length;
  }

  static async open(uint8, sourceLabel = "local.rulb") {
    if (uint8.length < TRAILER_LEN) throw new Error("RULB1 file truncated (< 48 B)");
    const trailerStart = uint8.length - TRAILER_LEN;
    const { indexSha, indexLen } = decodeTrailer(uint8.subarray(trailerStart));
    if (indexLen > trailerStart) throw new Error("RULB1 index exceeds file size");
    const indexStart = trailerStart - indexLen;
    const indexBytes = uint8.subarray(indexStart, trailerStart);
    const actualSha = await sha256Bytes(indexBytes);
    if (!bytesEqual(actualSha, indexSha)) throw new Error("RULB1 footer index SHA-256 mismatch");
    const entries = decodeIndex(indexBytes, indexStart);
    return new RulbBufferReader(uint8, entries, bytesToHex(indexSha), uint8.length, sourceLabel);
  }

  listEntries() {
    return Array.from(this.entries.values());
  }

  async readEntry(name) {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`Entry not found: ${name}`);
    const slice = this.bytes.subarray(entry.offset, entry.offset + entry.len);
    const actual = await sha256Bytes(slice);
    if (!bytesEqual(actual, entry.sha256)) {
      throw new Error(`SHA-256 mismatch for ${name} (tamper detected)`);
    }
    return slice.slice();
  }

  async readText(name) {
    const b = await this.readEntry(name);
    return new TextDecoder().decode(b);
  }

  async readJSON(name) {
    return JSON.parse(await this.readText(name));
  }

  async readFloat64(name) {
    const b = await this.readEntry(name);
    return new Float64Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 8));
  }

  async verifyAll() {
    let ok = 0;
    for (const e of this.entries.values()) {
      await this.readEntry(e.name);
      ok++;
    }
    return { ok, total: this.entries.size };
  }
}

// ---------------------------------------------------------------------------
// Remote HTTP Range Reader (2 requests to open + IndexedDB verified cache)
// ---------------------------------------------------------------------------

export class RulbRemoteReader {
  constructor(url, totalBytes, entries, indexShaHex) {
    this.url = url;
    this.totalBytes = totalBytes;
    this.entries = entries;
    this.indexShaHex = indexShaHex;
    this.sourceLabel = url;
    this.mode = "http-range";
    this.rangeRequests = 2;
    this.cacheHits = 0;
    this.bytesFetched = 0;
  }

  static async open(url) {
    // Try Range suffix request first (works on GitHub Pages, R2, S3, and AIKit-World-SI-Desktop :8422)
    try {
      const r1 = await fetch(url, { headers: { Range: `bytes=-${TRAILER_LEN}` } });
      if (r1.status === 206) {
        const cr = r1.headers.get("content-range") || "";
        const m = cr.match(/\/(\d+)\s*$/);
        if (!m) throw new Error("Missing Content-Range total size");
        const total = parseInt(m[1], 10);
        const trailerBuf = new Uint8Array(await r1.arrayBuffer());
        const { indexSha, indexLen } = decodeTrailer(trailerBuf);
        const indexStart = total - TRAILER_LEN - indexLen;
        const indexEnd = total - TRAILER_LEN - 1;
        const r2 = await fetch(url, { headers: { Range: `bytes=${indexStart}-${indexEnd}` } });
        if (r2.status !== 206) throw new Error(`Expected 206 for index, got ${r2.status}`);
        const indexBytes = new Uint8Array(await r2.arrayBuffer());
        const actualSha = await sha256Bytes(indexBytes);
        if (!bytesEqual(actualSha, indexSha)) throw new Error("RULB1 footer index SHA-256 mismatch");
        const entries = decodeIndex(indexBytes, indexStart);
        const reader = new RulbRemoteReader(url, total, entries, bytesToHex(indexSha));
        reader.bytesFetched = trailerBuf.length + indexBytes.length;
        return reader;
      }
      // Server returned 200 (ignored Range) — use the already-downloaded body directly!
      if (r1.ok) {
        const full = new Uint8Array(await r1.arrayBuffer());
        return RulbBufferReader.open(full, url);
      }
      throw new Error(`HTTP ${r1.status} loading ${url}`);
    } catch (err) {
      // Fallback full GET (handles strict CORS servers without Range preflight)
      const rFull = await fetch(url);
      if (!rFull.ok) throw new Error(`HTTP ${rFull.status} loading ${url}`);
      const full = new Uint8Array(await rFull.arrayBuffer());
      return RulbBufferReader.open(full, url);
    }
  }

  listEntries() {
    return Array.from(this.entries.values());
  }

  async readEntry(name) {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`Entry not found: ${name}`);
    const cacheKey = `${this.indexShaHex}:${name}`;
    const cached = await idbGet(IDB_STORE, cacheKey);
    if (cached instanceof Uint8Array && cached.length === entry.len) {
      const actual = await sha256Bytes(cached);
      if (bytesEqual(actual, entry.sha256)) {
        this.cacheHits++;
        return cached;
      }
    }
    const end = entry.offset + entry.len - 1;
    const resp = await fetch(this.url, { headers: { Range: `bytes=${entry.offset}-${end}` } });
    if (resp.status !== 206 && !resp.ok) {
      throw new Error(`HTTP ${resp.status} fetching entry ${name}`);
    }
    const data = new Uint8Array(await resp.arrayBuffer());
    const slice = resp.status === 206 ? data : data.subarray(entry.offset, entry.offset + entry.len);
    const actual = await sha256Bytes(slice);
    if (!bytesEqual(actual, entry.sha256)) {
      throw new Error(`SHA-256 mismatch for ${name} (tamper detected)`);
    }
    this.rangeRequests++;
    this.bytesFetched += slice.length;
    await idbPut(IDB_STORE, cacheKey, slice);
    return slice;
  }

  async readText(name) {
    const b = await this.readEntry(name);
    return new TextDecoder().decode(b);
  }

  async readJSON(name) {
    return JSON.parse(await this.readText(name));
  }

  async readFloat64(name) {
    const b = await this.readEntry(name);
    return new Float64Array(b.buffer, b.byteOffset, Math.floor(b.byteLength / 8));
  }

  async verifyAll() {
    let ok = 0;
    for (const e of this.entries.values()) {
      await this.readEntry(e.name);
      ok++;
    }
    return { ok, total: this.entries.size };
  }
}

// ---------------------------------------------------------------------------
// Deterministic Browser RULB1 Writer
// ---------------------------------------------------------------------------

export class RulbWriter {
  /**
   * entries: Array<{ name: string, kind?: number, data: Uint8Array }>
   * Returns { bytes: Uint8Array, sha256Hex: string, entryCount: number }
   */
  static async build(entries) {
    const enc = new TextEncoder();
    const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const records = [];
    let payloadLen = 0;
    let prev = null;

    for (const item of sorted) {
      if (item.name === prev) throw new Error(`Duplicate entry name: ${item.name}`);
      prev = item.name;
      const kind = item.kind ?? kindFromName(item.name);
      const data = item.data instanceof Uint8Array ? item.data : new Uint8Array(item.data);
      const sha = await sha256Bytes(data);
      const nameBytes = enc.encode(item.name);
      records.push({ nameBytes, kind, offset: payloadLen, len: data.length, sha, data });
      payloadLen += data.length;
    }

    let indexLen = 4;
    for (const r of records) {
      indexLen += 4 + r.nameBytes.length + 1 + 8 + 8 + 32;
    }
    const indexBytes = new Uint8Array(indexLen);
    const idv = new DataView(indexBytes.buffer);
    idv.setUint32(0, records.length, true);
    let pos = 4;
    for (const r of records) {
      idv.setUint32(pos, r.nameBytes.length, true);
      pos += 4;
      indexBytes.set(r.nameBytes, pos);
      pos += r.nameBytes.length;
      indexBytes[pos++] = r.kind;
      writeU64LE(idv, pos, r.offset);
      pos += 8;
      writeU64LE(idv, pos, r.len);
      pos += 8;
      indexBytes.set(r.sha, pos);
      pos += 32;
    }

    const indexSha = await sha256Bytes(indexBytes);
    const out = new Uint8Array(payloadLen + indexLen + TRAILER_LEN);
    let wpos = 0;
    for (const r of records) {
      out.set(r.data, wpos);
      wpos += r.data.length;
    }
    out.set(indexBytes, wpos);
    wpos += indexLen;
    out.set(indexSha, wpos);
    wpos += 32;
    const tdv = new DataView(out.buffer);
    writeU64LE(tdv, wpos, indexLen);
    wpos += 8;
    out.set(MAGIC, wpos);

    const bundleSha = await sha256Bytes(out);
    return { bytes: out, sha256Hex: bytesToHex(bundleSha), entryCount: records.length };
  }
}
