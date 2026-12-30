// Zero-dependency RULB1 single-file story packer & tamper-evident verifier.
// Wire-compatible with AIKitLLC/rul-sqlite `rulite_store::bundle::BundleView` (RULB1):
//   [sorted payloads...]
//   [index_bytes: count(u32 LE) || (name_len(u32 LE) || name_utf8 || kind(u8) || offset(u64 LE) || len(u64 LE) || sha256(32B))*]
//   [trailer 48B: index_sha256(32B) || index_len(u64 LE) || magic("RULB1\0\0\0", 8B)]

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process;

const BUNDLE_MAGIC: &[u8; 8] = b"RULB1\0\0\0";
const BUNDLE_TRAILER_LEN: usize = 32 + 8 + 8;

const KIND_MANIFEST: u8 = 1;
const KIND_COLUMN_DATA: u8 = 2;
const KIND_DICTIONARY: u8 = 3;
const KIND_VECTOR_DATA: u8 = 4;
const KIND_OTHER: u8 = 255;

const LEAK_PATTERNS: &[&str] = &[
    "/Users/",
    "ghp_",
    "github_pat_",
    "sk-",
    "AIza",
    "Bearer ",
];

// ---------------------------------------------------------------------------
// Pure-Rust FIPS 180-4 SHA-256
// ---------------------------------------------------------------------------

const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for chunk in padded.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K256[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn to_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0xf) as usize] as char);
    }
    s
}

// ---------------------------------------------------------------------------
// RULB1 bundle structures & codec
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
struct BundleEntry {
    name: String,
    kind: u8,
    offset: u64,
    len: u64,
    sha256: [u8; 32],
}

fn kind_from_name(name: &str) -> u8 {
    if name == "MANIFEST" || name.ends_with("/MANIFEST") || name == "manifest.json" {
        KIND_MANIFEST
    } else if name.ends_with(".ccol") || name.ends_with(".col") {
        KIND_COLUMN_DATA
    } else if name.ends_with(".dict") {
        KIND_DICTIONARY
    } else if name.ends_with(".vec") {
        KIND_VECTOR_DATA
    } else {
        KIND_OTHER
    }
}

fn kind_label(k: u8) -> &'static str {
    match k {
        KIND_MANIFEST => "Manifest",
        KIND_COLUMN_DATA => "ColumnData",
        KIND_DICTIONARY => "Dictionary",
        KIND_VECTOR_DATA => "VectorData",
        KIND_OTHER => "Other",
        _ => "Unknown",
    }
}

fn is_text_entry(name: &str, kind: u8) -> bool {
    kind == KIND_MANIFEST
        || name.ends_with(".json")
        || name.ends_with(".md")
        || name.ends_with(".txt")
        || name.ends_with(".pipe")
        || name.ends_with(".py")
        || name.ends_with(".js")
        || name.ends_with(".html")
        || name.ends_with(".svg")
}

fn check_leaks(name: &str, data: &[u8]) -> Result<(), String> {
    if let Ok(text) = std::str::from_utf8(data) {
        for pat in LEAK_PATTERNS {
            if text.contains(pat) {
                return Err(format!("leak pattern {pat:?} detected in entry {name:?}"));
            }
        }
    }
    Ok(())
}

fn encode_index(entries: &[BundleEntry]) -> Result<Vec<u8>, String> {
    let count = u32::try_from(entries.len()).map_err(|_| "entry count exceeds u32".to_string())?;
    let mut out = Vec::with_capacity(4 + entries.len() * 64);
    out.extend_from_slice(&count.to_le_bytes());
    for e in entries {
        let name_len =
            u32::try_from(e.name.len()).map_err(|_| format!("entry name too long: {}", e.name))?;
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(e.name.as_bytes());
        out.push(e.kind);
        out.extend_from_slice(&e.offset.to_le_bytes());
        out.extend_from_slice(&e.len.to_le_bytes());
        out.extend_from_slice(&e.sha256);
    }
    Ok(out)
}

fn build_bundle(mut entries: Vec<(String, u8, Vec<u8>)>) -> Result<Vec<u8>, String> {
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let mut total_payload = 0usize;
    let mut index_entries = Vec::with_capacity(entries.len());
    let mut prev_name: Option<&str> = None;

    for (name, kind, data) in &entries {
        if prev_name == Some(name.as_str()) {
            return Err(format!("duplicate entry {name:?}"));
        }
        if is_text_entry(name, *kind) {
            check_leaks(name, data)?;
        }
        prev_name = Some(name.as_str());
        let offset = total_payload as u64;
        let len = data.len() as u64;
        total_payload = total_payload
            .checked_add(data.len())
            .ok_or_else(|| "payload size overflow".to_string())?;
        let sha256 = sha256_bytes(data);
        index_entries.push(BundleEntry {
            name: name.clone(),
            kind: *kind,
            offset,
            len,
            sha256,
        });
    }

    let index_bytes = encode_index(&index_entries)?;
    let index_sha256 = sha256_bytes(&index_bytes);
    let mut bundle = Vec::with_capacity(total_payload + index_bytes.len() + BUNDLE_TRAILER_LEN);
    for (_, _, data) in &entries {
        bundle.extend_from_slice(data);
    }
    bundle.extend_from_slice(&index_bytes);
    bundle.extend_from_slice(&index_sha256);
    bundle.extend_from_slice(&(index_bytes.len() as u64).to_le_bytes());
    bundle.extend_from_slice(BUNDLE_MAGIC);
    Ok(bundle)
}

fn decode_index(index_bytes: &[u8], payload_len: usize) -> Result<BTreeMap<String, BundleEntry>, String> {
    if index_bytes.len() < 4 {
        return Err("corrupt index: missing entry count".into());
    }
    let count = u32::from_le_bytes([index_bytes[0], index_bytes[1], index_bytes[2], index_bytes[3]]) as usize;
    let mut pos = 4usize;
    let mut map = BTreeMap::new();
    for _ in 0..count {
        if index_bytes.len().saturating_sub(pos) < 4 {
            return Err("corrupt index: truncated name length".into());
        }
        let name_len = u32::from_le_bytes([
            index_bytes[pos],
            index_bytes[pos + 1],
            index_bytes[pos + 2],
            index_bytes[pos + 3],
        ]) as usize;
        pos += 4;
        let name_end = pos
            .checked_add(name_len)
            .ok_or_else(|| "corrupt index: name length overflow".to_string())?;
        let rest_end = name_end
            .checked_add(1 + 8 + 8 + 32)
            .ok_or_else(|| "corrupt index: entry metadata overflow".to_string())?;
        if rest_end > index_bytes.len() {
            return Err("corrupt index: truncated entry record".into());
        }
        let name = std::str::from_utf8(&index_bytes[pos..name_end])
            .map_err(|_| "corrupt index: entry name is not UTF-8".to_string())?
            .to_string();
        let kind = index_bytes[name_end];
        if !matches!(kind, KIND_MANIFEST | KIND_COLUMN_DATA | KIND_DICTIONARY | KIND_VECTOR_DATA | KIND_OTHER | 5..=10) {
            return Err(format!("corrupt index: unknown entry kind {kind}"));
        }
        let offset = u64::from_le_bytes(index_bytes[name_end + 1..name_end + 9].try_into().unwrap());
        let len = u64::from_le_bytes(index_bytes[name_end + 9..name_end + 17].try_into().unwrap());
        let mut sha256 = [0u8; 32];
        sha256.copy_from_slice(&index_bytes[name_end + 17..rest_end]);
        pos = rest_end;

        let end = offset
            .checked_add(len)
            .ok_or_else(|| format!("entry {name:?} range overflow"))?;
        if end > payload_len as u64 {
            return Err(format!("entry {name:?} out of bounds"));
        }
        if map.contains_key(&name) {
            return Err(format!("duplicate entry {name:?}"));
        }
        map.insert(
            name.clone(),
            BundleEntry {
                name,
                kind,
                offset,
                len,
                sha256,
            },
        );
    }
    if pos != index_bytes.len() {
        return Err("corrupt index: trailing unparsed bytes".into());
    }
    Ok(map)
}

fn verify_bundle(bytes: &[u8]) -> Result<(BTreeMap<String, BundleEntry>, [u8; 32]), String> {
    if bytes.len() < BUNDLE_TRAILER_LEN {
        return Err("bundle is truncated (< 48 bytes)".into());
    }
    let trailer_start = bytes.len() - BUNDLE_TRAILER_LEN;
    let trailer = &bytes[trailer_start..];
    if &trailer[40..48] != BUNDLE_MAGIC {
        return Err("invalid bundle magic (expected RULB1\\0\\0\\0)".into());
    }
    let index_len = u64::from_le_bytes(trailer[32..40].try_into().unwrap()) as usize;
    if index_len > trailer_start {
        return Err("bundle is truncated (index exceeds file size)".into());
    }
    let index_start = trailer_start - index_len;
    let index_bytes = &bytes[index_start..trailer_start];
    let expected_index_sha: [u8; 32] = trailer[0..32].try_into().unwrap();
    let actual_index_sha = sha256_bytes(index_bytes);
    if actual_index_sha != expected_index_sha {
        return Err("bundle footer index SHA-256 mismatch".into());
    }

    let entries = decode_index(index_bytes, index_start)?;
    for entry in entries.values() {
        let slice = read_verified_entry(bytes, entry)?;
        if is_text_entry(&entry.name, entry.kind) {
            check_leaks(&entry.name, slice)?;
        }
    }
    Ok((entries, sha256_bytes(bytes)))
}

fn read_verified_entry<'a>(bytes: &'a [u8], entry: &BundleEntry) -> Result<&'a [u8], String> {
    let start = entry.offset as usize;
    let end = start
        .checked_add(entry.len as usize)
        .ok_or_else(|| format!("entry {:?} range overflow", entry.name))?;
    if end > bytes.len() {
        return Err(format!("entry {:?} out of bounds", entry.name));
    }
    let slice = &bytes[start..end];
    if sha256_bytes(slice) != entry.sha256 {
        return Err(format!("entry {:?} SHA-256 mismatch (tamper detected)", entry.name));
    }
    Ok(slice)
}

fn collect_dir_files(base: &Path, dir: &Path, out: &mut Vec<(String, u8, Vec<u8>)>) -> Result<(), String> {
    let mut rd: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| format!("read_dir {}: {e}", dir.display()))?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .collect();
    rd.sort();
    for path in rd {
        let name_os = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name_os.starts_with('.') || name_os == "Thumbs.db" {
            continue;
        }
        if path.is_dir() {
            collect_dir_files(base, &path, out)?;
        } else if path.is_file() {
            let rel = path
                .strip_prefix(base)
                .map_err(|e| format!("strip_prefix: {e}"))?
                .to_string_lossy()
                .replace('\\', "/");
            if rel == "manifest.json" {
                continue;
            }
            let data = fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
            let kind = kind_from_name(&rel);
            out.push((rel, kind, data));
        }
    }
    Ok(())
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}

fn cmd_pack(args: &[String]) -> Result<(), String> {
    let mut manifest: Option<PathBuf> = None;
    let mut assets_dir: Option<PathBuf> = None;
    let mut out_path: Option<PathBuf> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--manifest" => {
                i += 1;
                manifest = Some(PathBuf::from(args.get(i).ok_or("missing --manifest value")?));
            }
            "--assets-dir" => {
                i += 1;
                assets_dir = Some(PathBuf::from(args.get(i).ok_or("missing --assets-dir value")?));
            }
            "--out" => {
                i += 1;
                out_path = Some(PathBuf::from(args.get(i).ok_or("missing --out value")?));
            }
            other => return Err(format!("unknown flag: {other}")),
        }
        i += 1;
    }

    let manifest_path = manifest.ok_or("required: --manifest <path>")?;
    let assets_path = assets_dir.ok_or("required: --assets-dir <dir>")?;
    let out = out_path.ok_or("required: --out <file.rulb>")?;

    let mut entries = Vec::new();
    let manifest_bytes =
        fs::read(&manifest_path).map_err(|e| format!("read manifest {}: {e}", manifest_path.display()))?;
    entries.push(("manifest.json".to_string(), KIND_MANIFEST, manifest_bytes));
    collect_dir_files(&assets_path, &assets_path, &mut entries)?;

    let bundle = build_bundle(entries)?;
    let (verified_entries, bundle_sha) = verify_bundle(&bundle)?;

    if let Some(parent) = out.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
        }
    }
    let mut f = fs::File::create(&out).map_err(|e| format!("create {}: {e}", out.display()))?;
    f.write_all(&bundle).map_err(|e| format!("write {}: {e}", out.display()))?;

    println!(
        "{{\"ok\":true,\"format\":\"RULB1\",\"entries\":{},\"bytes\":{},\"sha256\":\"{}\"}}",
        verified_entries.len(),
        bundle.len(),
        to_hex(&bundle_sha)
    );
    Ok(())
}

fn cmd_verify(args: &[String]) -> Result<(), String> {
    let path = args.first().ok_or("usage: rulb-story-pack verify <file.rulb>")?;
    let bytes = fs::read(path).map_err(|e| format!("read {path}: {e}"))?;
    let (entries, bundle_sha) = verify_bundle(&bytes)?;
    println!(
        "{{\"ok\":true,\"format\":\"RULB1\",\"entries\":{},\"bytes\":{},\"leaks\":0,\"sha256\":\"{}\"}}",
        entries.len(),
        bytes.len(),
        to_hex(&bundle_sha)
    );
    Ok(())
}

fn cmd_list(args: &[String]) -> Result<(), String> {
    let path = args.first().ok_or("usage: rulb-story-pack list <file.rulb>")?;
    let bytes = fs::read(path).map_err(|e| format!("read {path}: {e}"))?;
    let (entries, bundle_sha) = verify_bundle(&bytes)?;
    let mut json = format!(
        "{{\"format\":\"RULB1\",\"bytes\":{},\"sha256\":\"{}\",\"entries\":[",
        bytes.len(),
        to_hex(&bundle_sha)
    );
    for (i, e) in entries.values().enumerate() {
        if i > 0 {
            json.push(',');
        }
        json.push_str(&format!(
            "{{\"name\":\"{}\",\"kind\":\"{}\",\"offset\":{},\"len\":{},\"sha256\":\"{}\"}}",
            json_escape(&e.name),
            kind_label(e.kind),
            e.offset,
            e.len,
            to_hex(&e.sha256)
        ));
    }
    json.push_str("]}");
    println!("{json}");
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let res = match args.first().map(|s| s.as_str()) {
        Some("pack") => cmd_pack(&args[1..]),
        Some("verify") => cmd_verify(&args[1..]),
        Some("list") => cmd_list(&args[1..]),
        _ => Err("usage: rulb-story-pack <pack|verify|list> ...".into()),
    };
    if let Err(err) = res {
        eprintln!("error: {err}");
        process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_canonical_order() {
        let entries = vec![
            ("scenes_3d/s1.pipe".into(), KIND_OTHER, b"sphere(r=1)".to_vec()),
            ("manifest.json".into(), KIND_MANIFEST, b"{\"title\":\"Tay Du Ky\"}".to_vec()),
            ("tables/chapters_id.col".into(), KIND_COLUMN_DATA, 1.0f64.to_le_bytes().to_vec()),
        ];
        let bundle = build_bundle(entries).expect("build ok");
        let (map, _sha) = verify_bundle(&bundle).expect("verify ok");
        let keys: Vec<&str> = map.keys().map(|s| s.as_str()).collect();
        assert_eq!(keys, vec!["manifest.json", "scenes_3d/s1.pipe", "tables/chapters_id.col"]);
        assert_eq!(map["manifest.json"].kind, KIND_MANIFEST);
        assert_eq!(map["tables/chapters_id.col"].kind, KIND_COLUMN_DATA);
        assert_eq!(map["scenes_3d/s1.pipe"].kind, KIND_OTHER);
    }

    #[test]
    fn rejects_one_bit_tamper_everywhere() {
        let entries = vec![
            ("manifest.json".into(), KIND_MANIFEST, b"{\"ok\":true}".to_vec()),
            ("assets/a.bin".into(), KIND_OTHER, vec![1, 2, 3, 4, 5, 6, 7, 8]),
        ];
        let bundle = build_bundle(entries).expect("build ok");

        // Payload bit flip
        let mut t1 = bundle.clone();
        t1[0] ^= 0x01;
        assert!(verify_bundle(&t1).is_err());

        // Index bit flip
        let mut t2 = bundle.clone();
        let idx_pos = bundle.len() - BUNDLE_TRAILER_LEN - 5;
        t2[idx_pos] ^= 0x01;
        assert!(verify_bundle(&t2).is_err());

        // Trailer magic bit flip
        let mut t3 = bundle.clone();
        let last = bundle.len() - 1;
        t3[last] ^= 0x01;
        assert!(verify_bundle(&t3).is_err());
    }

    #[test]
    fn rejects_leaked_local_paths_and_tokens() {
        let fake_home = format!("/{}/alice/secret", "Users");
        let leak_entries = vec![
            ("manifest.json".into(), KIND_MANIFEST, format!("{{\"path\":\"{fake_home}\"}}").into_bytes()),
        ];
        assert!(build_bundle(leak_entries).is_err());

        let fake_tok = format!("{}123456", "ghp_");
        let token_entries = vec![
            ("workflow/SKILL.md".into(), KIND_OTHER, format!("token={fake_tok}").into_bytes()),
        ];
        assert!(build_bundle(token_entries).is_err());
    }
}
