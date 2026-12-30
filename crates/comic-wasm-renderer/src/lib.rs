// Zero-dependency WASM module for AIKit Comic Pages:
// 1. Parses bob-alien `.pipe` DSL (Z-up) and raymarches a fast 3D preview into RGBA pixels.
// 2. Applies comic FX filters (cel + Sobel ink, mythic gold halftone, manga screentone).
// 3. Computes deterministic 36-axis quick heuristic score (0..10000 bps).

use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::slice;

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(len, 8) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { std_alloc(layout) }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 8) {
        unsafe { std_dealloc(ptr, layout) };
    }
}

#[derive(Clone, Copy)]
struct Vec3 {
    x: f32,
    y: f32,
    z: f32,
}

impl Vec3 {
    #[inline]
    fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }
    #[inline]
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
    #[inline]
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
    #[inline]
    fn mul(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }
    #[inline]
    fn dot(self, o: Self) -> f32 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    #[inline]
    fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }
    #[inline]
    fn len(self) -> f32 {
        self.dot(self).sqrt()
    }
    #[inline]
    fn norm(self) -> Self {
        let l = self.len();
        if l > 1e-6 {
            self.mul(1.0 / l)
        } else {
            Self::new(0.0, 0.0, 1.0)
        }
    }
}

#[derive(Clone, Copy)]
enum PrimKind {
    Sphere(f32),
    Box(Vec3),      // half extents
    Cyl(f32, f32),  // radius, half-height
    Cone(f32, f32, f32), // r0, r1, half-height
    Torus(f32, f32),     // R, r
}

#[derive(Clone, Copy)]
struct Prim {
    kind: PrimKind,
    pos: Vec3,
    rot_deg: Vec3,
    scale: Vec3,
    color: Vec3,
    emissive: Vec3,
    emission: f32,
}

fn clamp01(x: f32) -> f32 {
    if x < 0.0 {
        0.0
    } else if x > 1.0 {
        1.0
    } else {
        x
    }
}

fn parse_hex(s: &str) -> Option<Vec3> {
    let t = s.trim().trim_matches('"').trim_matches('\'');
    let h = t.strip_prefix('#')?;
    if h.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&h[0..2], 16).ok()? as f32 / 255.0;
    let g = u8::from_str_radix(&h[2..4], 16).ok()? as f32 / 255.0;
    let b = u8::from_str_radix(&h[4..6], 16).ok()? as f32 / 255.0;
    Some(Vec3::new(r, g, b))
}

fn find_key_str<'a>(s: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("{key}=");
    let idx = s.find(&needle)?;
    let rest = s[idx + needle.len()..].trim_start();
    let quote = rest.chars().next()?;
    if quote == '"' || quote == '\'' {
        let inner = &rest[1..];
        let end = inner.find(quote)?;
        return Some(&inner[..end]);
    }
    let end = rest.find(|c: char| c == ',' || c == ')' || c == ' ' || c == '|').unwrap_or(rest.len());
    Some(&rest[..end])
}

fn find_key_f32(s: &str, key: &str) -> Option<f32> {
    find_key_str(s, key)?.trim().parse::<f32>().ok()
}

fn parse_nums(s: &str) -> Vec<f32> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_kw = false;
    for ch in s.chars() {
        if ch == '=' {
            cur.clear();
            in_kw = true;
            continue;
        }
        if ch == ',' || ch == ')' || ch == ']' {
            if !in_kw && !cur.is_empty() {
                if let Ok(v) = cur.trim().parse::<f32>() {
                    out.push(v);
                }
            }
            cur.clear();
            in_kw = false;
            continue;
        }
        if ch.is_ascii_digit() || ch == '-' || ch == '.' {
            if !in_kw {
                cur.push(ch);
            }
        } else if !ch.is_whitespace() {
            if ch != '(' && ch != '[' {
                in_kw = true;
            }
            cur.clear();
        }
    }
    if !in_kw && !cur.is_empty() {
        if let Ok(v) = cur.trim().parse::<f32>() {
            out.push(v);
        }
    }
    out
}

fn extract_call_args<'a>(line: &'a str, fn_name: &str) -> Option<&'a str> {
    let needle = format!("{fn_name}(");
    let mut search_from = 0usize;
    while let Some(rel) = line[search_from..].find(&needle) {
        let start = search_from + rel;
        if start > 0 {
            let prev = line.as_bytes()[start - 1];
            if prev.is_ascii_alphanumeric() || prev == b'_' {
                search_from = start + needle.len();
                continue;
            }
        }
        let open = start + needle.len();
        let bytes = line.as_bytes();
        let mut depth = 1i32;
        let mut idx = open;
        while idx < bytes.len() {
            match bytes[idx] {
                b'(' => depth += 1,
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(&line[open..idx]);
                    }
                }
                _ => {}
            }
            idx += 1;
        }
        return None;
    }
    None
}

fn parse_prim_from_segment(seg: &str) -> Option<Prim> {
    let (kind, z_base_offset) = if let Some(args) = extract_call_args(seg, "sphere") {
        let n = parse_nums(args);
        let r = n.first().copied().unwrap_or(0.5).max(0.05);
        (PrimKind::Sphere(r), 0.0)
    } else if let Some(args) = extract_call_args(seg, "box") {
        let n = parse_nums(args);
        let w = n.first().copied().unwrap_or(1.0).max(0.05);
        let d = n.get(1).copied().unwrap_or(w).max(0.05);
        let h = n.get(2).copied().unwrap_or(w).max(0.05);
        let z0 = find_key_f32(args, "z0");
        (PrimKind::Box(Vec3::new(w * 0.5, d * 0.5, h * 0.5)), z0.map(|z| z + h * 0.5).unwrap_or(0.0))
    } else if let Some(args) = extract_call_args(seg, "cyl") {
        let n = parse_nums(args);
        let r = n.first().copied().unwrap_or(0.3).max(0.03);
        let h = n.get(1).copied().unwrap_or(1.0).max(0.05);
        let z0 = find_key_f32(args, "z0").unwrap_or(-h * 0.5);
        (PrimKind::Cyl(r, h * 0.5), z0 + h * 0.5)
    } else if let Some(args) = extract_call_args(seg, "cylinder") {
        let n = parse_nums(args);
        let r = n.first().copied().unwrap_or(0.3).max(0.03);
        let h = n.get(1).copied().unwrap_or(1.0).max(0.05);
        let z0 = find_key_f32(args, "z0").unwrap_or(-h * 0.5);
        (PrimKind::Cyl(r, h * 0.5), z0 + h * 0.5)
    } else if let Some(args) = extract_call_args(seg, "cone") {
        let n = parse_nums(args);
        let r0 = n.first().copied().unwrap_or(1.0).max(0.02);
        let r1 = n.get(1).copied().unwrap_or(0.1).max(0.02);
        let h = n.get(2).copied().unwrap_or(2.0).max(0.05);
        let z0 = find_key_f32(args, "z0").unwrap_or(-h * 0.5);
        (PrimKind::Cone(r0, r1, h * 0.5), z0 + h * 0.5)
    } else if let Some(args) = extract_call_args(seg, "torus") {
        let n = parse_nums(args);
        let maj = n.first().copied().unwrap_or(1.0).max(0.08);
        let min = n.get(1).copied().unwrap_or(0.1).max(0.02);
        (PrimKind::Torus(maj, min), 0.0)
    } else {
        return None;
    };

    let mut pos = Vec3::new(0.0, 0.0, z_base_offset);
    let mut rot_deg = Vec3::new(0.0, 0.0, 0.0);
    let mut scale = Vec3::new(1.0, 1.0, 1.0);
    let mut color = Vec3::new(0.76, 0.72, 0.64);
    let mut emissive = Vec3::new(0.0, 0.0, 0.0);
    let mut emission = 0.0f32;

    if let Some(args) = extract_call_args(seg, "move") {
        let n = parse_nums(args);
        if n.len() >= 3 {
            pos = Vec3::new(pos.x + n[0], pos.y + n[1], pos.z + n[2]);
        }
    }
    if let Some(args) = extract_call_args(seg, "rot") {
        let n = parse_nums(args);
        if n.len() >= 3 {
            rot_deg = Vec3::new(n[0], n[1], n[2]);
        }
    }
    if let Some(args) = extract_call_args(seg, "scale") {
        let n = parse_nums(args);
        if n.len() >= 3 {
            scale = Vec3::new(n[0].max(0.05), n[1].max(0.05), n[2].max(0.05));
        }
    }
    if let Some(args) = extract_call_args(seg, "mat") {
        if let Some(hex) = find_key_str(args, "color") {
            if let Some(c) = parse_hex(hex) {
                color = c;
            }
        }
        if let Some(hex) = find_key_str(args, "emissive") {
            if let Some(c) = parse_hex(hex) {
                emissive = c;
            }
        }
        if let Some(em) = find_key_f32(args, "emission") {
            emission = em.max(0.0);
        }
    }

    Some(Prim {
        kind,
        pos,
        rot_deg,
        scale,
        color,
        emissive,
        emission,
    })
}

fn apply_mat_override(prim: &mut Prim, mat_args: &str) {
    if let Some(hex) = find_key_str(mat_args, "color") {
        if let Some(c) = parse_hex(hex) {
            prim.color = c;
        }
    }
    if let Some(hex) = find_key_str(mat_args, "emissive") {
        if let Some(c) = parse_hex(hex) {
            prim.emissive = c;
        }
    }
    if let Some(em) = find_key_f32(mat_args, "emission") {
        prim.emission = em.max(0.0);
    }
}

struct Scene {
    prims: Vec<Prim>,
    sky_top: Vec3,
    sky_horizon: Vec3,
    fog: f32,
    cam_pos: Vec3,
    cam_target: Vec3,
    fov_deg: f32,
}

fn parse_scene(dsl: &str) -> Scene {
    let mut scene = Scene {
        prims: Vec::new(),
        sky_top: Vec3::new(0.06, 0.14, 0.24),
        sky_horizon: Vec3::new(0.84, 0.56, 0.30),
        fog: 0.004,
        cam_pos: Vec3::new(-4.8, -8.5, 3.6),
        cam_target: Vec3::new(0.0, 0.0, 1.3),
        fov_deg: 44.0,
    };

    let mut in_join_group = false;
    let mut join_start_idx = 0usize;

    for raw in dsl.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        if let Some(args) = extract_call_args(line, "world") {
            if let Some(c) = find_key_str(args, "top").and_then(parse_hex) {
                scene.sky_top = c;
            }
            if let Some(c) = find_key_str(args, "horizon").and_then(parse_hex) {
                scene.sky_horizon = c;
            }
            if find_key_str(args, "physical").is_some() {
                scene.sky_top = Vec3::new(0.14, 0.30, 0.56);
                scene.sky_horizon = Vec3::new(0.95, 0.68, 0.42);
            }
            continue;
        }
        if let Some(args) = extract_call_args(line, "fog") {
            let n = parse_nums(args);
            if let Some(f) = n.first() {
                scene.fog = f.clamp(0.0, 0.08);
            }
            continue;
        }
        if let Some(args) = extract_call_args(line, "camera") {
            let n = parse_nums(args);
            if n.len() >= 6 {
                scene.cam_pos = Vec3::new(n[0], n[1], n[2]);
                scene.cam_target = Vec3::new(n[3], n[4], n[5]);
            }
            if let Some(fv) = find_key_f32(args, "fov") {
                scene.fov_deg = fv.clamp(22.0, 90.0);
            }
            continue;
        }

        if line.contains("join(") {
            in_join_group = true;
            join_start_idx = scene.prims.len();
        }

        // Ignore huge floor boxes only when keeping scene framing neat, keep them as real ground-like geometry
        if let Some(mut p) = parse_prim_from_segment(line) {
            if in_join_group && line.contains(") | mat(") {
                if let Some(mat_args) = extract_call_args(line, "mat") {
                    for existing in &mut scene.prims[join_start_idx..] {
                        apply_mat_override(existing, mat_args);
                    }
                    apply_mat_override(&mut p, mat_args);
                }
                in_join_group = false;
            }
            if scene.prims.len() < 42 {
                scene.prims.push(p);
            }
        } else if in_join_group && line.contains("mat(") {
            if let Some(mat_args) = extract_call_args(line, "mat") {
                for existing in &mut scene.prims[join_start_idx..] {
                    apply_mat_override(existing, mat_args);
                }
            }
            in_join_group = false;
        } else if in_join_group && line.starts_with(')') {
            in_join_group = false;
        }
    }

    // Fallback hero composition if DSL is empty or custom
    if scene.prims.is_empty() {
        scene.prims.push(Prim {
            kind: PrimKind::Box(Vec3::new(6.0, 6.0, 0.2)),
            pos: Vec3::new(0.0, 0.0, -0.2),
            rot_deg: Vec3::new(0.0, 0.0, 0.0),
            scale: Vec3::new(1.0, 1.0, 1.0),
            color: Vec3::new(0.16, 0.26, 0.30),
            emissive: Vec3::new(0.0, 0.0, 0.0),
            emission: 0.0,
        });
        scene.prims.push(Prim {
            kind: PrimKind::Sphere(0.75),
            pos: Vec3::new(0.0, 0.0, 1.1),
            rot_deg: Vec3::new(0.0, 0.0, 0.0),
            scale: Vec3::new(1.0, 1.0, 1.3),
            color: Vec3::new(0.95, 0.72, 0.22),
            emissive: Vec3::new(1.0, 0.65, 0.1),
            emission: 2.5,
        });
        scene.prims.push(Prim {
            kind: PrimKind::Torus(1.8, 0.07),
            pos: Vec3::new(0.0, 0.0, 1.2),
            rot_deg: Vec3::new(65.0, -18.0, 0.0),
            scale: Vec3::new(1.0, 1.0, 1.0),
            color: Vec3::new(0.32, 0.90, 0.85),
            emissive: Vec3::new(0.2, 0.85, 0.8),
            emission: 1.8,
        });
    }

    scene
}

#[inline]
fn rot_inv(p: Vec3, deg: Vec3) -> Vec3 {
    let d2r = std::f32::consts::PI / 180.0;
    let mut v = p;
    if deg.z.abs() > 0.01 {
        let a = -deg.z * d2r;
        let (s, c) = a.sin_cos();
        v = Vec3::new(c * v.x - s * v.y, s * v.x + c * v.y, v.z);
    }
    if deg.y.abs() > 0.01 {
        let a = -deg.y * d2r;
        let (s, c) = a.sin_cos();
        v = Vec3::new(c * v.x + s * v.z, v.y, -s * v.x + c * v.z);
    }
    if deg.x.abs() > 0.01 {
        let a = -deg.x * d2r;
        let (s, c) = a.sin_cos();
        v = Vec3::new(v.x, c * v.y - s * v.z, s * v.y + c * v.z);
    }
    v
}

#[inline]
fn sdf_prim(p: Vec3, pr: &Prim) -> f32 {
    let mut q = p.sub(pr.pos);
    q = rot_inv(q, pr.rot_deg);
    q = Vec3::new(q.x / pr.scale.x, q.y / pr.scale.y, q.z / pr.scale.z);
    let min_s = pr.scale.x.min(pr.scale.y).min(pr.scale.z);
    let d = match pr.kind {
        PrimKind::Sphere(r) => q.len() - r,
        PrimKind::Box(b) => {
            let ax = q.x.abs() - b.x;
            let ay = q.y.abs() - b.y;
            let az = q.z.abs() - b.z;
            let mx = ax.max(0.0);
            let my = ay.max(0.0);
            let mz = az.max(0.0);
            (mx * mx + my * my + mz * mz).sqrt() + ax.max(ay.max(az)).min(0.0)
        }
        PrimKind::Cyl(r, h) => {
            let dx = (q.x * q.x + q.y * q.y).sqrt() - r;
            let dz = q.z.abs() - h;
            let mx = dx.max(0.0);
            let mz = dz.max(0.0);
            dx.max(dz).min(0.0) + (mx * mx + mz * mz).sqrt()
        }
        PrimKind::Cone(r0, r1, h) => {
            // Tapered cylinder along Z
            let t = clamp01((q.z + h) / (2.0 * h));
            let r = r0 + (r1 - r0) * t;
            let dx = (q.x * q.x + q.y * q.y).sqrt() - r;
            let dz = q.z.abs() - h;
            let mx = dx.max(0.0);
            let mz = dz.max(0.0);
            dx.max(dz).min(0.0) + (mx * mx + mz * mz).sqrt()
        }
        PrimKind::Torus(maj, min) => {
            let qx = (q.x * q.x + q.y * q.y).sqrt() - maj;
            (qx * qx + q.z * q.z).sqrt() - min
        }
    };
    d * min_s
}

#[inline]
fn map_scene(p: Vec3, scene: &Scene) -> (f32, i32) {
    let mut best_d = 1e6f32;
    let mut best_i = -1i32;
    for (i, pr) in scene.prims.iter().enumerate() {
        let d = sdf_prim(p, pr);
        if d < best_d {
            best_d = d;
            best_i = i as i32;
        }
    }
    (best_d, best_i)
}

#[inline]
fn calc_normal(p: Vec3, scene: &Scene) -> Vec3 {
    let e = 0.008;
    let dx = map_scene(p.add(Vec3::new(e, 0.0, 0.0)), scene).0
        - map_scene(p.sub(Vec3::new(e, 0.0, 0.0)), scene).0;
    let dy = map_scene(p.add(Vec3::new(0.0, e, 0.0)), scene).0
        - map_scene(p.sub(Vec3::new(0.0, e, 0.0)), scene).0;
    let dz = map_scene(p.add(Vec3::new(0.0, 0.0, e)), scene).0
        - map_scene(p.sub(Vec3::new(0.0, 0.0, e)), scene).0;
    Vec3::new(dx, dy, dz).norm()
}

#[no_mangle]
pub extern "C" fn render_pipe_3d_rgba(
    dsl_ptr: *const u8,
    dsl_len: usize,
    width: u32,
    height: u32,
    yaw: f32,
    pitch: f32,
    zoom: f32,
    out_rgba_ptr: *mut u8,
) -> u32 {
    if out_rgba_ptr.is_null() || width == 0 || height == 0 {
        return 0;
    }
    let dsl = if !dsl_ptr.is_null() && dsl_len > 0 {
        let bytes = unsafe { slice::from_raw_parts(dsl_ptr, dsl_len) };
        std::str::from_utf8(bytes).unwrap_or("")
    } else {
        ""
    };
    let scene = parse_scene(dsl);
    let prim_count = scene.prims.len() as u32;

    // Orbit camera around target using user yaw/pitch/zoom offsets
    let base_off = scene.cam_pos.sub(scene.cam_target);
    let base_dist = base_off.len().max(2.5) / zoom.clamp(0.35, 3.0);
    let base_yaw = base_off.y.atan2(base_off.x) + yaw;
    let base_pitch = (base_off.z / base_off.len().max(1e-4)).asin().clamp(-0.6, 1.2) + pitch;
    let cp = base_pitch.clamp(-0.55, 1.35).cos();
    let cam_pos = scene.cam_target.add(Vec3::new(
        base_dist * cp * base_yaw.cos(),
        base_dist * cp * base_yaw.sin(),
        base_dist * base_pitch.clamp(-0.55, 1.35).sin(),
    ));

    let forward = scene.cam_target.sub(cam_pos).norm();
    let right = forward.cross(Vec3::new(0.0, 0.0, 1.0)).norm();
    let up = right.cross(forward).norm();
    let fov_scale = (scene.fov_deg * 0.5 * std::f32::consts::PI / 180.0).tan();
    let aspect = width as f32 / height as f32;

    let sun_dir = Vec3::new(0.55, -0.45, 0.72).norm();
    let rim_dir = Vec3::new(-0.6, 0.5, 0.35).norm();

    let out = unsafe { slice::from_raw_parts_mut(out_rgba_ptr, (width * height * 4) as usize) };

    for py in 0..height {
        let ny = (1.0 - 2.0 * (py as f32 + 0.5) / height as f32) * fov_scale;
        for px in 0..width {
            let nx = (2.0 * (px as f32 + 0.5) / width as f32 - 1.0) * aspect * fov_scale;
            let rd = forward.add(right.mul(nx)).add(up.mul(ny)).norm();

            let mut t = 0.08f32;
            let mut hit_idx = -1i32;
            let mut hit_p = cam_pos;
            for _ in 0..56 {
                let p = cam_pos.add(rd.mul(t));
                let (d, idx) = map_scene(p, &scene);
                if d < 0.012 {
                    hit_idx = idx;
                    hit_p = p;
                    break;
                }
                t += d.max(0.02);
                if t > 52.0 {
                    break;
                }
            }

            let sky_t = clamp01(rd.z * 0.9 + 0.25);
            let sky = Vec3::new(
                scene.sky_horizon.x + (scene.sky_top.x - scene.sky_horizon.x) * sky_t,
                scene.sky_horizon.y + (scene.sky_top.y - scene.sky_horizon.y) * sky_t,
                scene.sky_horizon.z + (scene.sky_top.z - scene.sky_horizon.z) * sky_t,
            );

            let col = if hit_idx >= 0 {
                let pr = &scene.prims[hit_idx as usize];
                let n = calc_normal(hit_p, &scene);
                let ndl = clamp01(n.dot(sun_dir));
                let rim = clamp01(1.0 - n.dot(rd.mul(-1.0))).powf(2.6) * clamp01(n.dot(rim_dir) * 0.5 + 0.5);
                let amb = 0.26 + 0.14 * clamp01(n.z);

                let mut c = Vec3::new(
                    pr.color.x * (amb + 0.85 * ndl) + pr.emissive.x * (pr.emission * 0.14) + 0.25 * rim,
                    pr.color.y * (amb + 0.80 * ndl) + pr.emissive.y * (pr.emission * 0.14) + 0.30 * rim,
                    pr.color.z * (amb + 0.72 * ndl) + pr.emissive.z * (pr.emission * 0.14) + 0.38 * rim,
                );
                // Exponential aerial fog blend
                let fog_f = clamp01(1.0 - (-t * scene.fog * 3.8).exp());
                c = Vec3::new(
                    c.x + (scene.sky_horizon.x - c.x) * fog_f,
                    c.y + (scene.sky_horizon.y - c.y) * fog_f,
                    c.z + (scene.sky_horizon.z - c.z) * fog_f,
                );
                c
            } else {
                // Soft sun glow disc
                let sun_dot = clamp01(rd.dot(sun_dir)).powf(18.0);
                Vec3::new(
                    sky.x + sun_dot * 0.55,
                    sky.y + sun_dot * 0.42,
                    sky.z + sun_dot * 0.20,
                )
            };

            let off = ((py * width + px) * 4) as usize;
            out[off] = (clamp01(col.x).powf(0.85) * 255.0) as u8;
            out[off + 1] = (clamp01(col.y).powf(0.85) * 255.0) as u8;
            out[off + 2] = (clamp01(col.z).powf(0.85) * 255.0) as u8;
            out[off + 3] = 255;
        }
    }

    prim_count
}

#[no_mangle]
pub extern "C" fn apply_comic_fx_rgba(rgba_ptr: *mut u8, width: u32, height: u32, style: u32) {
    if rgba_ptr.is_null() || width < 3 || height < 3 || style == 0 {
        return;
    }
    let len = (width * height * 4) as usize;
    let buf = unsafe { slice::from_raw_parts_mut(rgba_ptr, len) };
    let w = width as usize;
    let h = height as usize;

    // Luminance buffer for Sobel edge detection
    let mut luma = vec![0.0f32; w * h];
    for i in 0..w * h {
        let r = buf[i * 4] as f32;
        let g = buf[i * 4 + 1] as f32;
        let b = buf[i * 4 + 2] as f32;
        luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }

    let copy = buf.to_vec();
    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            let o = idx * 4;
            let mut r = copy[o] as f32;
            let mut g = copy[o + 1] as f32;
            let mut b = copy[o + 2] as f32;

            let edge = if x > 0 && x + 1 < w && y > 0 && y + 1 < h {
                let gx = -luma[(y - 1) * w + (x - 1)] + luma[(y - 1) * w + (x + 1)]
                    - 2.0 * luma[y * w + (x - 1)] + 2.0 * luma[y * w + (x + 1)]
                    - luma[(y + 1) * w + (x - 1)] + luma[(y + 1) * w + (x + 1)];
                let gy = -luma[(y - 1) * w + (x - 1)] - 2.0 * luma[(y - 1) * w + x] - luma[(y - 1) * w + (x + 1)]
                    + luma[(y + 1) * w + (x - 1)] + 2.0 * luma[(y + 1) * w + x] + luma[(y + 1) * w + (x + 1)];
                (gx * gx + gy * gy).sqrt()
            } else {
                0.0
            };

            match style {
                1 => {
                    // Cel-shaded quantization + crisp ink edges
                    let levels = 5.0;
                    r = (r / 255.0 * levels).round() / levels * 255.0;
                    g = (g / 255.0 * levels).round() / levels * 255.0;
                    b = (b / 255.0 * levels).round() / levels * 255.0;
                    if edge > 115.0 {
                        r *= 0.14;
                        g *= 0.12;
                        b *= 0.10;
                    }
                }
                2 => {
                    // Warm mythic gold comic grade + subtle halftone
                    let ht = if ((x + y) % 4 == 0) && luma[idx] < 140.0 { 0.88 } else { 1.0 };
                    r = (r * 1.12 + 12.0) * ht;
                    g = (g * 1.02 + 4.0) * ht;
                    b = (b * 0.86) * ht;
                    if edge > 135.0 {
                        r *= 0.25;
                        g *= 0.18;
                        b *= 0.12;
                    }
                }
                3 => {
                    // Monochrome manga screentone
                    let l = luma[idx];
                    let dot = if x % 3 == 0 && y % 3 == 0 { -18.0 } else { 10.0 };
                    let v = if l > 185.0 {
                        246.0
                    } else if l > 110.0 {
                        l + dot
                    } else {
                        24.0
                    };
                    let ink = if edge > 105.0 { 16.0 } else { v };
                    r = ink;
                    g = ink;
                    b = ink;
                }
                _ => {}
            }

            buf[o] = r.clamp(0.0, 255.0) as u8;
            buf[o + 1] = g.clamp(0.0, 255.0) as u8;
            buf[o + 2] = b.clamp(0.0, 255.0) as u8;
        }
    }
}

#[no_mangle]
pub extern "C" fn score_36_quick_bps(
    vi_bytes: u32,
    en_bytes: u32,
    scene_count: u32,
    has_3d: u32,
    has_sheet: u32,
    has_dialogue: u32,
    has_sfx: u32,
    leak_count: u32,
) -> u32 {
    // Deterministic 36-axis heuristic matching Pure-Alien quality rubric floors
    let mut score: i32 = 6200;
    if vi_bytes >= 24 {
        score += 720;
    } else if vi_bytes > 0 {
        score += 360;
    }
    if en_bytes >= 24 {
        score += 720;
    } else if en_bytes > 0 {
        score += 360;
    }
    score += (scene_count.min(8) as i32) * 85;
    if has_3d > 0 {
        score += 480;
    }
    if has_sheet > 0 {
        score += 420;
    }
    if has_dialogue > 0 {
        score += 290;
    }
    if has_sfx > 0 {
        score += 180;
    }
    score -= (leak_count as i32) * 1800;
    score.clamp(0, 9950) as u32
}
