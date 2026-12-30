//! js/scan/detect.js: finds the sheet of paper in a photo. Straight lines that
//! could be its edges, and blobs that differ from the surroundings, are each
//! judged by how well a real edge runs along all four sides.
use crate::pixels::shrink;
use crate::{round, Image};
use std::f64::consts::PI;

const SIZE: usize = 500;

type Point = [f64; 2];
type Quad = [Point; 4];
type Plane = Vec<f32>;

pub struct Found {
    pub corners: Quad,
    pub confidence: f64,
    pub open: u32,
    pub paper: f64,
    pub photo: bool,
}

/// The three colour planes of the reduced photo.
struct Scene {
    channels: [Plane; 3],
    w: usize,
    h: usize,
}

impl Scene {
    fn at(&self, c: usize, p: usize) -> f64 {
        self.channels[c][p] as f64
    }
    fn holds(&self, x: f64, y: f64) -> bool {
        x >= 0.0 && y >= 0.0 && x < self.w as f64 && y < self.h as f64
    }
    fn index(&self, x: f64, y: f64) -> usize {
        y as usize * self.w + x as usize
    }
}

fn planes(image: &Image) -> [Plane; 3] {
    [0, 1, 2].map(|c| image.data.chunks_exact(4).map(|p| p[c] as f32).collect())
}

fn blur(src: &[f32], w: usize, h: usize) -> Plane {
    let mut tmp = vec![0f32; w * h];
    let mut out = vec![0f32; w * h];
    let five = |a: f32, b: f32, c: f32, d: f32, e: f32| {
        ((a as f64 + 4.0 * b as f64 + 6.0 * c as f64 + 4.0 * d as f64 + e as f64) / 16.0) as f32
    };
    let back = |v: usize, d: usize| v.saturating_sub(d);
    for y in 0..h {
        let line = &src[y * w..(y + 1) * w];
        for x in 0..w {
            let on = |d: usize| (x + d).min(w - 1);
            tmp[y * w + x] = five(line[back(x, 2)], line[back(x, 1)], line[x], line[on(1)], line[on(2)]);
        }
    }
    for y in 0..h {
        let on = |d: usize| (y + d).min(h - 1);
        for x in 0..w {
            let t = |row: usize| tmp[row * w + x];
            out[y * w + x] = five(t(back(y, 2)), t(back(y, 1)), t(y), t(on(1)), t(on(2)));
        }
    }
    out
}

/// Strongest colour-channel gradient at every pixel.
struct Gradients {
    gx: Plane,
    gy: Plane,
    mag: Plane,
}

fn gradients(scene: &Scene) -> Gradients {
    let (w, h) = (scene.w, scene.h);
    let mut g = Gradients { gx: vec![0f32; w * h], gy: vec![0f32; w * h], mag: vec![0f32; w * h] };
    for c in &scene.channels {
        for y in 1..h.saturating_sub(1) {
            for x in 1..w.saturating_sub(1) {
                let p = y * w + x;
                let v = |i: usize| c[i] as f64;
                let dx = v(p - w + 1) + 2.0 * v(p + 1) + v(p + w + 1) - v(p - w - 1) - 2.0 * v(p - 1) - v(p + w - 1);
                let dy = v(p + w - 1) + 2.0 * v(p + w) + v(p + w + 1) - v(p - w - 1) - 2.0 * v(p - w) - v(p - w + 1);
                let m = dx.hypot(dy) / 4.0;
                if m > g.mag[p] as f64 {
                    g.mag[p] = m as f32;
                    g.gx[p] = (dx / 4.0) as f32;
                    g.gy[p] = (dy / 4.0) as f32;
                }
            }
        }
    }
    g
}

fn percentile(values: &[f32], fraction: f64) -> f64 {
    let mut bins = [0u32; 512];
    for &v in values {
        bins[(v as usize).min(511)] += 1;
    }
    let mut left = values.len() as f64 * fraction;
    for (i, &count) in bins.iter().enumerate() {
        left -= count as f64;
        if left <= 0.0 {
            return i as f64;
        }
    }
    511.0
}

/// A line in normal form: (cos, sin, distance).
#[derive(Clone, Copy)]
struct Line {
    t: f64,
    s: f64,
    r: f64,
}

/// Straight lines through edge pixels.
fn hough_lines(g: &Gradients, w: usize, h: usize, threshold: f64) -> Vec<Line> {
    const STEP: f64 = 2.0;
    const THETAS: i64 = 180;
    let diagonal = (w as f64).hypot(h as f64).ceil();
    let rhos = ((2.0 * diagonal) / STEP).ceil() as i64 + 1;
    let mut votes = vec![0f32; (THETAS * rhos) as usize];
    let cos: Plane = (0..THETAS).map(|t| (t as f64 * PI / 180.0).cos() as f32).collect();
    let sin: Plane = (0..THETAS).map(|t| (t as f64 * PI / 180.0).sin() as f32).collect();
    for y in 2..h.saturating_sub(2) {
        for x in 2..w.saturating_sub(2) {
            let p = y * w + x;
            let m = g.mag[p] as f64;
            if m < threshold {
                continue;
            }
            // Keep only the crest of each edge.
            let (ux, uy) = (g.gx[p] as f64 / m, g.gy[p] as f64 / m);
            let q = round(uy) as isize * w as isize + round(ux) as isize;
            if g.mag[(p as isize + q) as usize] as f64 > m || g.mag[(p as isize - q) as usize] as f64 > m {
                continue;
            }
            let angle = round(uy.atan2(ux) * 180.0 / PI) as i64;
            for d in -6i64..=6 {
                let t = (angle + d).rem_euclid(THETAS);
                let rho = ((x as f64 * cos[t as usize] as f64 + y as f64 * sin[t as usize] as f64 + diagonal) / STEP) as i64;
                let slot = &mut votes[(t * rhos + rho) as usize];
                *slot = (*slot as f64 + (1.0 - d.abs() as f64 / 10.0)) as f32;
            }
        }
    }
    let mut lines = Vec::new();
    let least = w.min(h) as f64 * 0.12;
    while lines.len() < 18 {
        let mut best = 0f32;
        let mut index = 0usize;
        for (i, &v) in votes.iter().enumerate() {
            if v > best {
                best = v;
                index = i;
            }
        }
        if (best as f64) < least {
            break;
        }
        let (t, r) = (index as i64 / rhos, index as i64 % rhos);
        lines.push(Line { t: cos[t as usize] as f64, s: sin[t as usize] as f64, r: (r as f64 + 0.5) * STEP - diagonal });
        for dt in -9i64..=9 {
            let (mut tt, mut rr) = (t + dt, r);
            if tt < 0 || tt >= THETAS {
                tt = (tt + THETAS) % THETAS;
                rr = round((2.0 * diagonal) / STEP) as i64 - r;
            }
            for dr in -8i64..=8 {
                if rr + dr >= 0 && rr + dr < rhos {
                    votes[(tt * rhos + rr + dr) as usize] = 0.0;
                }
            }
        }
    }
    lines
}

fn meet(a: Line, b: Line) -> Option<Point> {
    let det = a.t * b.s - a.s * b.t;
    if det.abs() < 0.2 {
        return None;
    }
    Some([(a.r * b.s - a.s * b.r) / det, (a.t * b.r - a.r * b.t) / det])
}

fn area(q: &[Point]) -> f64 {
    let mut sum = 0.0;
    for (i, &[x, y]) in q.iter().enumerate() {
        let [nx, ny] = q[(i + 1) % q.len()];
        sum += x * ny - nx * y;
    }
    sum.abs() / 2.0
}

fn distance(a: Point, b: Point) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

/// Orders four points top-left, top-right, bottom-right, bottom-left.
fn ordered(points: Quad) -> Quad {
    let cx = points.iter().fold(0.0, |s, p| s + p[0]) / 4.0;
    let cy = points.iter().fold(0.0, |s, p| s + p[1]) / 4.0;
    let mut around = points;
    around.sort_by(|a, b| {
        let (ta, tb) = ((a[1] - cy).atan2(a[0] - cx), (b[1] - cy).atan2(b[0] - cx));
        ta.partial_cmp(&tb).unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut first = 0;
    for i in 1..4 {
        if around[i][0] + around[i][1] < around[first][0] + around[first][1] {
            first = i;
        }
    }
    [0, 1, 2, 3].map(|i| around[(first + i) % 4])
}

fn plausible(q: &Quad, w: f64, h: f64) -> bool {
    if q.iter().any(|&[x, y]| x < -w * 0.04 || y < -h * 0.04 || x > w * 1.04 || y > h * 1.04) {
        return false;
    }
    for i in 0..4 {
        let (a, b, c) = (q[(i + 3) % 4], q[i], q[(i + 1) % 4]);
        let u = [a[0] - b[0], a[1] - b[1]];
        let v = [c[0] - b[0], c[1] - b[1]];
        if v[0] * u[1] - v[1] * u[0] <= 0.0 {
            return false; // must stay convex
        }
        let mut size = u[0].hypot(u[1]) * v[0].hypot(v[1]);
        if size == 0.0 || size.is_nan() {
            size = 1.0;
        }
        let angle = ((u[0] * v[0] + u[1] * v[1]) / size).acos() * 180.0 / PI;
        if angle < 40.0 || angle > 140.0 {
            return false;
        }
        if v[0].hypot(v[1]) < w.min(h) * 0.12 {
            return false;
        }
    }
    area(q) > w * h * 0.1
}

/// Where a point (s, t) of the unit square falls inside the outline, clamped to
/// the picture.
fn within(q: &Quad, s: f64, t: f64, w: usize, h: usize) -> (usize, usize) {
    let [tl, tr, br, bl] = *q;
    let x = (tl[0] * (1.0 - s) + tr[0] * s) * (1.0 - t) + (bl[0] * (1.0 - s) + br[0] * s) * t;
    let y = (tl[1] * (1.0 - s) + tr[1] * s) * (1.0 - t) + (bl[1] * (1.0 - s) + br[1] * s) * t;
    let clamp = |v: f64, size: usize| (v as i64).clamp(0, size as i64 - 1) as usize;
    (clamp(x, w), clamp(y, h))
}

fn sorted(mut values: Plane) -> Plane {
    values.sort_unstable_by(f32::total_cmp);
    values
}

/// The colour of the blank paper inside an outline: a high value in each channel.
fn paper_colour(q: &Quad, scene: &Scene) -> [f64; 3] {
    let mut samples: [Plane; 3] = [Vec::with_capacity(256), Vec::with_capacity(256), Vec::with_capacity(256)];
    for v in 0..16 {
        for u in 0..16 {
            let (x, y) = within(q, (u as f64 + 0.5) / 16.0, (v as f64 + 0.5) / 16.0, scene.w, scene.h);
            for c in 0..3 {
                samples[c].push(scene.channels[c][y * scene.w + x]);
            }
        }
    }
    samples.map(|list| sorted(list)[204] as f64)
}

struct Side {
    score: f64,
    border: bool,
    step: [f64; 3],
    nx: f64,
    ny: f64,
}

/// Whether blank paper carries on beyond side `i`.
fn papery(q: &Quad, i: usize, paper: [f64; 3], side: &Side, scene: &Scene) -> bool {
    let ([ax, ay], [bx, by]) = (q[i], q[(i + 1) % 4]);
    let (nx, ny) = (side.nx, side.ny);
    let (mut same, mut matching, mut looked) = (0, 0, 0);
    for k in 0..30 {
        let t = 0.08 + (0.84 * k as f64) / 29.0;
        let (x, y) = (ax + (bx - ax) * t, ay + (by - ay) * t);
        let (ix, iy) = (round(x + nx * 9.0), round(y + ny * 9.0));
        if !scene.holds(ix, iy) {
            continue;
        }
        let p = scene.index(ix, iy);
        let (mut alike, mut papers, mut outside) = (false, false, false);
        // Look a little further too: a title bar or rule can sit just past a false edge.
        for reach in [14.0, 26.0, 38.0, 52.0, 66.0] {
            let (ox, oy) = (round(x - nx * reach), round(y - ny * reach));
            if !scene.holds(ox, oy) {
                break;
            }
            outside = true;
            let o = scene.index(ox, oy);
            let (mut apart, mut light, mut from_paper) = (0.0f64, 0.0f64, 0.0f64);
            for c in 0..3 {
                apart = apart.max((scene.at(c, p) - scene.at(c, o)).abs());
                from_paper = from_paper.max((scene.at(c, o) - paper[c]).abs());
                light += scene.at(c, o);
            }
            if reach == 14.0 && apart < 14.0 && light > 270.0 {
                alike = true;
            }
            if from_paper < 24.0 && light > 270.0 {
                papers = true;
            }
        }
        if !outside {
            continue;
        }
        looked += 1;
        same += alike as i32;
        matching += papers as i32;
    }
    looked > 15 && (same as f64 > looked as f64 * 0.65 || matching as f64 > looked as f64 * 0.65)
}

fn length3(v: [f64; 3]) -> f64 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

/// How many sides carry straight on past a corner with the same step in colour.
fn continues(q: &Quad, sides: &[Side], scene: &Scene) -> i32 {
    let mut count = 0;
    for i in 0..4 {
        let Side { step, nx, ny, .. } = sides[i];
        let size = length3(step);
        if size < 4.0 {
            continue;
        }
        let (a, b) = (q[i], q[(i + 1) % 4]);
        let length = distance(a, b);
        let (dx, dy) = ((b[0] - a[0]) / length, (b[1] - a[1]) / length);
        for ([cx, cy], sign) in [(a, -1.0), (b, 1.0)] {
            let (mut same, mut looked) = (0, 0);
            for d in (9..=45).step_by(3) {
                let d = d as f64;
                let (x, y) = (cx + dx * d * sign, cy + dy * d * sign);
                let (ix, iy, ox, oy) = (round(x + nx * 5.0), round(y + ny * 5.0), round(x - nx * 5.0), round(y - ny * 5.0));
                if !scene.holds(ix, iy) || !scene.holds(ox, oy) {
                    continue;
                }
                looked += 1;
                let mut along = 0.0;
                for c in 0..3 {
                    along += (scene.at(c, scene.index(ix, iy)) - scene.at(c, scene.index(ox, oy))) * step[c];
                }
                if along > size * size * 0.55 {
                    same += 1;
                }
            }
            if looked > 6 && same as f64 > looked as f64 * 0.75 {
                count += 1;
            }
        }
    }
    count
}

/// How convincingly the four sides of `q` follow real edges, 0..1, and how many
/// of them lie on the picture's border.
fn judge(q: &Quad, scene: &Scene, g: &Gradients, threshold: f64) -> (f64, u32) {
    const SAMPLES: usize = 40;
    let (w, h) = (scene.w as f64, scene.h as f64);
    let mut sides: Vec<Side> = Vec::with_capacity(4);
    for i in 0..4 {
        let ([ax, ay], [bx, by]) = (q[i], q[(i + 1) % 4]);
        let length = (bx - ax).hypot(by - ay);
        let (nx, ny) = (-(by - ay) / length, (bx - ax) / length); // points into the quad
        let (mut hits, mut border, mut seen, mut brighter) = (0u32, 0u32, 0u32, 0u32);
        let mut mean = [0.0f64; 3];
        for k in 0..SAMPLES {
            let t = 0.03 + (0.94 * k as f64) / (SAMPLES - 1) as f64;
            let (x, y) = (ax + (bx - ax) * t, ay + (by - ay) * t);
            let (ox, oy) = (round(x - nx * 6.0), round(y - ny * 6.0));
            if ox < 1.0 || oy < 1.0 || ox >= w - 1.0 || oy >= h - 1.0 {
                border += 1;
                continue;
            }
            let mut best = 0.0f64;
            for d in -3..=3 {
                let (px, py) = (round(x + nx * d as f64), round(y + ny * d as f64));
                if !scene.holds(px, py) {
                    continue;
                }
                let p = scene.index(px, py);
                let along = (g.gx[p] as f64 * nx + g.gy[p] as f64 * ny).abs();
                if along > best && along > g.mag[p] as f64 * 0.75 {
                    best = along;
                }
            }
            if best > threshold * 0.55 {
                hits += 1;
            }
            let (ix, iy) = (round(x + nx * 6.0), round(y + ny * 6.0));
            if !scene.holds(ix, iy) {
                continue;
            }
            seen += 1;
            let mut light = 0.0;
            for c in 0..3 {
                let d = scene.at(c, scene.index(ix, iy)) - scene.at(c, scene.index(ox, oy));
                mean[c] += d;
                light += d;
            }
            if light > 24.0 {
                brighter += 1;
            }
        }
        let inside = SAMPLES as u32 - border;
        // A side lying on the photo's own border says nothing either way.
        let support = (hits as f64 + border as f64 * 0.42) / SAMPLES as f64;
        let contrast = if seen > 0 { (length3(mean) / seen as f64 / 45.0).min(1.0) } else { 0.4 };
        let lighter = if seen > 0 { brighter as f64 / seen as f64 } else { 0.4 };
        // Same colour on both sides means a printed line, not the edge of the sheet.
        let printed = if seen as usize > SAMPLES / 2 && length3(mean) / (seen as f64) < 9.0 { 0.55 } else { 1.0 };
        sides.push(Side {
            score: (support * 0.6 + contrast * 0.2 + lighter * 0.2) * printed,
            border: (inside as usize) < SAMPLES / 2,
            step: mean.map(|m| if seen > 0 { m / seen as f64 } else { 0.0 }),
            nx,
            ny,
        });
    }
    let overrun = continues(q, &sides, scene);
    let paper = paper_colour(q, scene);
    for i in 0..4 {
        if papery(q, i, paper, &sides[i], scene) {
            sides[i].score *= 0.6;
        }
    }
    let geometric = sides.iter().fold(1.0, |p, s| p * s.score).powf(0.25);
    let weakest = sides.iter().fold(f64::INFINITY, |m, s| m.min(s.score));
    let borders = sides.iter().filter(|s| s.border).count() as u32;
    let score = (geometric * 0.65 + weakest * 0.35) * (if borders > 2 { 0.5 } else { 1.0 }) * 0.7f64.powf(overrun as f64);
    (score, borders)
}

fn otsu(values: &[f32]) -> f64 {
    let mut bins = [0u32; 256];
    for &v in values {
        bins[(v as usize).min(255)] += 1;
    }
    let total = values.len() as f64;
    let sum = bins.iter().enumerate().fold(0.0, |s, (i, &n)| s + i as f64 * n as f64);
    let (mut below, mut sum_below, mut best, mut cut) = (0.0f64, 0.0f64, 0.0f64, 127usize);
    for i in 0..256 {
        below += bins[i] as f64;
        sum_below += i as f64 * bins[i] as f64;
        if below == 0.0 || below == total {
            continue;
        }
        let gap = sum_below / below - (sum - sum_below) / (total - below);
        let spread = below * (total - below) * (gap * gap);
        if spread > best {
            best = spread;
            cut = i;
        }
    }
    cut as f64
}

/// Grows (or shrinks) a mask by `radius`, across and then down.
fn morph(mask: &[u8], w: usize, h: usize, radius: usize, grow: bool) -> Vec<u8> {
    let pass = |src: &[u8], step: usize, lines: usize, length: usize, stride: usize| {
        let mut out = vec![0u8; src.len()];
        for l in 0..lines {
            for i in 0..length {
                let mut v = u8::from(!grow);
                for j in i.saturating_sub(radius)..=(i + radius).min(length - 1) {
                    if (src[l * stride + j * step] != 0) == grow {
                        v = u8::from(grow);
                        break;
                    }
                }
                out[l * stride + i * step] = v;
            }
        }
        out
    };
    pass(&pass(mask, 1, h, w, w), w, w, h, 1)
}

/// The largest connected blob of `mask`, as its outline points per row.
fn largest_blob(mask: &[u8], w: usize, h: usize) -> Vec<Point> {
    let mut label = vec![0u32; w * h];
    let mut stack = Vec::new();
    let (mut best, mut best_size, mut id) = (0u32, 0usize, 0u32);
    for start in 0..w * h {
        if mask[start] == 0 || label[start] != 0 {
            continue;
        }
        id += 1;
        let mut size = 0;
        stack.push(start);
        label[start] = id;
        while let Some(p) = stack.pop() {
            let x = p % w;
            size += 1;
            let around = [
                (x > 0).then(|| p - 1),
                (x < w - 1).then(|| p + 1),
                (p >= w).then(|| p - w),
                (p + w < w * h).then(|| p + w),
            ];
            for n in around.into_iter().flatten() {
                if mask[n] != 0 && label[n] == 0 {
                    label[n] = id;
                    stack.push(n);
                }
            }
        }
        if size > best_size {
            best_size = size;
            best = id;
        }
    }
    if (best_size as f64) < (w * h) as f64 * 0.1 {
        return Vec::new();
    }
    let mut points = Vec::new();
    for y in 0..h {
        let row = &label[y * w..(y + 1) * w];
        if let Some(first) = row.iter().position(|&l| l == best) {
            let last = row.iter().rposition(|&l| l == best).unwrap_or(first);
            points.push([first as f64, y as f64]);
            points.push([last as f64, y as f64]);
        }
    }
    points
}

fn hull(points: &[Point]) -> Vec<Point> {
    let mut sorted = points.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let half = |list: &mut dyn Iterator<Item = &Point>| {
        let mut out: Vec<Point> = Vec::new();
        for &p in list {
            while out.len() > 1 {
                let ([ax, ay], [bx, by]) = (out[out.len() - 2], out[out.len() - 1]);
                if (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) > 0.0 {
                    break;
                }
                out.pop();
            }
            out.push(p);
        }
        out.pop();
        out
    };
    let mut lower = half(&mut sorted.iter());
    lower.extend(half(&mut sorted.iter().rev()));
    lower
}

/// The biggest four-cornered shape that fits a blob's convex outline.
fn quad_of(points: &[Point]) -> Option<Quad> {
    let mut shape = hull(points);
    if shape.len() < 4 {
        return None;
    }
    // Drop the corner that matters least until a manageable number remain.
    while shape.len() > 24 {
        let (mut least, mut at) = (f64::INFINITY, 0);
        for i in 0..shape.len() {
            let lost = area(&[shape[(i + shape.len() - 1) % shape.len()], shape[i], shape[(i + 1) % shape.len()]]);
            if lost < least {
                least = lost;
                at = i;
            }
        }
        shape.remove(at);
    }
    let (mut best, mut size) = (None, 0.0);
    let n = shape.len();
    for a in 0..n {
        for b in a + 1..n {
            for c in b + 1..n {
                for d in c + 1..n {
                    let q = [shape[a], shape[b], shape[c], shape[d]];
                    let s = area(&q);
                    if s > size {
                        size = s;
                        best = Some(q);
                    }
                }
            }
        }
    }
    best.map(ordered)
}

fn blobs(scene: &Scene) -> Vec<Quad> {
    let (w, h) = (scene.w, scene.h);
    let n = w * h;
    // The colour around the picture's rim. A picture too thin to have one
    // leaves NaN, as reading past the end does in JavaScript.
    let median: [f64; 3] = [0, 1, 2].map(|c| {
        let channel = &scene.channels[c];
        let mut border = Vec::new();
        let mut asked = 0usize;
        let mut look = |i: isize| {
            asked += 1;
            if i >= 0 && (i as usize) < n {
                border.push(channel[i as usize]);
            }
        };
        for x in 0..w {
            for y in [1, h as isize - 2] {
                look(y * w as isize + x as isize);
            }
        }
        for y in 0..h {
            for x in [1, w as isize - 2] {
                look((y * w) as isize + x);
            }
        }
        sorted(border).get(asked >> 1).map_or(f64::NAN, |&v| v as f64)
    });
    let mut apart = vec![0f32; n];
    let mut light = vec![0f32; n];
    let mut pale = vec![0f32; n];
    for p in 0..n {
        let (r, g, b) = (scene.at(0, p), scene.at(1, p), scene.at(2, p));
        apart[p] = (r - median[0]).abs().max((g - median[1]).abs()).max((b - median[2]).abs()) as f32;
        light[p] = ((r + g + b) / 3.0) as f32;
        pale[p] = (light[p] as f64 - (r.max(g).max(b) - r.min(g).min(b))).max(0.0) as f32;
    }
    [apart, light, pale]
        .iter()
        .filter_map(|map| {
            let cut = otsu(map);
            let mask: Vec<u8> = map.iter().map(|&v| u8::from(v as f64 > cut)).collect();
            // Close up the print, then cut thin bridges to the background.
            let mask = morph(&morph(&mask, w, h, 3, true), w, h, 3, false);
            let mask = morph(&morph(&mask, w, h, 2, false), w, h, 2, true);
            quad_of(&largest_blob(&mask, w, h))
        })
        .collect()
}

/// Snaps each side onto the sharpest edge nearby, at higher resolution.
fn refine(q: Quad, image: &Image) -> Quad {
    let (w, h) = (image.width, image.height);
    let value = |x: f64, y: f64, c: usize| image.data[(y as usize * w + x as usize) * 4 + c] as i32;
    let reach = (round(w.max(h) as f64 * 0.008) as i64).max(6);
    let holds = |x: f64, y: f64| x >= 0.0 && y >= 0.0 && x < w as f64 && y < h as f64;
    let lines: Vec<Line> = (0..4)
        .map(|i| {
            let (a, b) = (q[i], q[(i + 1) % 4]);
            let length = distance(a, b);
            let (dx, dy) = ((b[0] - a[0]) / length, (b[1] - a[1]) / length);
            let (nx, ny) = (-dy, dx);
            let mut found: Vec<(f64, f64)> = Vec::new(); // (along, offset)
            for k in 0..80 {
                let t = 0.04 + (0.92 * k as f64) / 79.0;
                let (x, y) = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
                let mut best = 7.0;
                let mut at = None;
                for d in -reach..=reach {
                    let d = d as f64;
                    let (x1, y1) = (round(x + nx * (d + 2.0)), round(y + ny * (d + 2.0)));
                    let (x0, y0) = (round(x + nx * (d - 2.0)), round(y + ny * (d - 2.0)));
                    if !holds(x0, y0) || !holds(x1, y1) {
                        continue;
                    }
                    let step = (0..3).map(|c| (value(x1, y1, c) - value(x0, y0, c)).abs()).max().unwrap_or(0);
                    // Prefer the edge closest to the first guess when several are alike.
                    let score = step as f64 * (1.0 - (0.3 * d.abs()) / reach as f64);
                    if score > best {
                        best = score;
                        at = Some(d);
                    }
                }
                if let Some(d) = at {
                    found.push(((t - 0.5) * length, d));
                }
            }
            let (mut offset, mut slope) = (0.0, 0.0);
            if found.len() > 20 {
                // Fit d = offset + slope·t, ignoring stray hits more each round.
                let mut weights = vec![1.0; found.len()];
                for _ in 0..6 {
                    let (mut s, mut st, mut sd, mut stt, mut std) = (0.0, 0.0, 0.0, 0.0, 0.0);
                    for (&(t, d), &v) in found.iter().zip(&weights) {
                        s += v;
                        st += v * t;
                        sd += v * d;
                        stt += v * t * t;
                        std += v * t * d;
                    }
                    let det: f64 = s * stt - st * st;
                    if det.abs() < 1e-6 {
                        break;
                    }
                    slope = (s * std - st * sd) / det;
                    offset = (sd - slope * st) / s;
                    for (weight, &(t, d)) in weights.iter_mut().zip(&found) {
                        let off = (d - offset - slope * t) / 1.5;
                        *weight = 1.0 / (1.0 + off * off);
                    }
                }
            }
            let (mx, my) = ((a[0] + b[0]) / 2.0 + nx * offset, (a[1] + b[1]) / 2.0 + ny * offset);
            let (ldx, ldy) = (dx + nx * slope, dy + ny * slope);
            let norm = ldx.hypot(ldy);
            let (lt, ls) = (-ldy / norm, ldx / norm);
            Line { t: lt, s: ls, r: lt * mx + ls * my }
        })
        .collect();
    [0, 1, 2, 3].map(|i| match meet(lines[(i + 3) % 4], lines[i]) {
        Some(hit) if distance(q[i], hit) < reach as f64 * 2.5 => hit,
        _ => q[i],
    })
}

/// The most convincing four-sided outline at one sensitivity.
fn search(scene: &Scene, threshold: impl Fn(&Gradients) -> f64) -> (Option<Quad>, f64, u32) {
    let (w, h) = (scene.w, scene.h);
    let g = gradients(scene);
    let limit = threshold(&g);
    let mut lines = hough_lines(&g, w, h, limit);
    // The photo's own borders stand in for edges that are out of frame.
    let (right, bottom) = (w as f64 - 1.0, h as f64 - 1.0);
    lines.extend([(1.0, 0.0, 0.0), (1.0, 0.0, right), (0.0, 1.0, 0.0), (0.0, 1.0, bottom)].map(|(t, s, r)| Line { t, s, r }));
    let (across, down): (Vec<Line>, Vec<Line>) = lines.into_iter().partition(|l| l.s.abs() > l.t.abs());
    let mut candidates = blobs(scene);
    for a in 0..across.len() {
        for b in a + 1..across.len() {
            for c in 0..down.len() {
                for d in c + 1..down.len() {
                    let corners = [meet(across[a], down[c]), meet(across[a], down[d]), meet(across[b], down[d]), meet(across[b], down[c])];
                    if let [Some(p0), Some(p1), Some(p2), Some(p3)] = corners {
                        candidates.push(ordered([p0, p1, p2, p3]));
                    }
                }
            }
        }
    }
    let (mut quad, mut top, mut confidence, mut open) = (None, 0.0, 0.0, 0);
    for q in candidates {
        if !plausible(&q, w as f64, h as f64) {
            continue;
        }
        let (score, borders) = judge(&q, scene, &g, limit);
        // Between equally good outlines, the bigger one is the page (not a box on it).
        let rank = score * (area(&q) / (w * h) as f64).powf(0.3);
        if rank > top {
            top = rank;
            quad = Some(q);
            confidence = score;
            open = borders;
        }
    }
    (quad, confidence, open)
}

/// Whether the picture came out of a camera: screenshots and drawings have runs
/// of exactly equal pixels; a sensor never does.
fn photographic(image: &Image) -> bool {
    let size = image.width * image.height;
    let (mut same, mut seen) = (0u32, 0u32);
    let step = (size / 20000).max(1);
    for p in (7..size.saturating_sub(1)).step_by(step) {
        let i = p * 4;
        seen += 1;
        if image.data[i..i + 3] == image.data[i + 4..i + 7] {
            same += 1;
        }
    }
    (same as f64 / seen as f64) < 0.42
}

/// Share of the area inside `q` that looks like blank paper.
fn paper_share(small: &Image, q: &Quad) -> f64 {
    let mut lights = vec![0f32; 2500];
    let mut colours = vec![0f32; 2500];
    for v in 0..50 {
        for u in 0..50 {
            let k = v * 50 + u;
            let (x, y) = within(q, (u as f64 + 0.5) / 50.0, (v as f64 + 0.5) / 50.0, small.width, small.height);
            let i = (y * small.width + x) * 4;
            let [r, g, b] = [0, 1, 2].map(|c| small.data[i + c] as f64);
            let high = r.max(g).max(b);
            lights[k] = ((r + g + b) / 3.0) as f32;
            colours[k] = if high > 0.0 { ((high - r.min(g).min(b)) / high) as f32 } else { 0.0 };
        }
    }
    let bright = sorted(lights.clone())[2250] as f64;
    let paper = (0..2500)
        .filter(|&k| lights[k] as f64 > bright * 0.55 && lights[k] > 70.0 && (colours[k] as f64) < 0.36)
        .count();
    paper as f64 / 2500.0
}

pub fn find_document(image: &Image) -> Found {
    let small = shrink(image, SIZE);
    let (w, h) = (small.width, small.height);
    let scene = Scene { channels: planes(&small).map(|c| blur(&c, w, h)), w, h };
    let photo = photographic(image);
    let (mut quad, mut confidence, mut open) = search(&scene, |g| percentile(&g.mag, 0.93).max(9.0));
    if quad.is_none() || confidence < 0.5 {
        // Pale paper on a pale table: look again for much fainter edges, and be
        // harder to convince.
        let soft = Scene { channels: [0, 1, 2].map(|c| blur(&scene.channels[c], w, h)), w, h };
        let second = search(&soft, |g| (percentile(&g.mag, 0.9) * 0.3).max(2.5));
        quad = if second.1 >= 0.8 { second.0 } else { None };
        (confidence, open) = (second.1, second.2);
    }
    let Some(quad) = quad else {
        let corners = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
        return Found { corners, confidence: 0.0, open: 4, paper: 0.0, photo };
    };
    let large = shrink(image, 1400);
    let k = large.width as f64 / w as f64;
    let refined = refine(quad.map(|[x, y]| [x * k, y * k]), &large);
    let corners = refined.map(|[x, y]| [(x / large.width as f64).clamp(0.0, 1.0), (y / large.height as f64).clamp(0.0, 1.0)]);
    Found { corners, confidence, open, paper: paper_share(&small, &quad), photo }
}
