//! js/scan/enhance.js: makes a photographed page look scanned.
use crate::{byte, round, Image};

#[derive(Clone, Copy, PartialEq)]
pub enum Mode {
    Auto,
    Gray,
    Bw,
}

pub const BILEVEL: u32 = 1;
pub const KEPT_COLOURS: u32 = 2;

const WHITE: f64 = 0.95;

fn luminance(r: f64, g: f64, b: f64) -> f64 {
    0.299 * r + 0.587 * g + 0.114 * b
}

/// One channel per pixel (or per grid cell), stored as the JavaScript stores it.
type Plane = Vec<f32>;

fn filter2d(src: &[f32], w: usize, h: usize, radius: usize, pick: fn(&[f32]) -> f64) -> Plane {
    let mut tmp = vec![0f32; w * h];
    let mut out = vec![0f32; w * h];
    let mut window = vec![0f32; radius * 2 + 1];
    for y in 0..h {
        for x in 0..w {
            for (d, slot) in window.iter_mut().enumerate() {
                *slot = src[y * w + (x + d).saturating_sub(radius).min(w - 1)];
            }
            tmp[y * w + x] = pick(&window) as f32;
        }
    }
    for y in 0..h {
        for x in 0..w {
            for (d, slot) in window.iter_mut().enumerate() {
                *slot = tmp[(y + d).saturating_sub(radius).min(h - 1) * w + x];
            }
            out[y * w + x] = pick(&window) as f32;
        }
    }
    out
}

fn highest(a: &[f32]) -> f64 {
    a[1..].iter().fold(a[0], |m, &v| if v > m { v } else { m }) as f64
}

fn lowest(a: &[f32]) -> f64 {
    a[1..].iter().fold(a[0], |m, &v| if v < m { v } else { m }) as f64
}

fn average(a: &[f32]) -> f64 {
    a.iter().fold(0.0f64, |s, &v| s + v as f64) / a.len() as f64
}

fn sorted(values: &[f32]) -> Plane {
    let mut copy = values.to_vec();
    copy.sort_unstable_by(f32::total_cmp);
    copy
}

/// A bright-but-not-brightest colour for every cell: print and glints are ignored.
fn cell_colours(image: &Image, cell: usize, gw: usize, gh: usize) -> [Plane; 3] {
    let mut grid = [vec![0f32; gw * gh], vec![0f32; gw * gh], vec![0f32; gw * gh]];
    for gy in 0..gh {
        for gx in 0..gw {
            let mut bins = [[0u32; 256]; 3];
            let mut count = 0u32;
            for y in (gy * cell..image.height.min((gy + 1) * cell)).step_by(2) {
                for x in (gx * cell..image.width.min((gx + 1) * cell)).step_by(2) {
                    let i = (y * image.width + x) * 4;
                    for c in 0..3 {
                        bins[c][image.data[i + c] as usize] += 1;
                    }
                    count += 1;
                }
            }
            for c in 0..3 {
                let mut left = (count as f64 * 0.15).max(1.0);
                let mut v = 255usize;
                while v > 0 {
                    left -= bins[c][v] as f64;
                    if left <= 0.0 {
                        break;
                    }
                    v -= 1;
                }
                grid[c][gy * gw + gx] = v as f32;
            }
        }
    }
    grid
}

fn neighbours(p: usize, gw: usize, gh: usize) -> [Option<usize>; 4] {
    let (x, y) = (p % gw, p / gw);
    [
        (x > 0).then(|| p - 1),
        (x < gw - 1).then(|| p + 1),
        (y > 0).then(|| p - gw),
        (y < gh - 1).then(|| p + gw),
    ]
}

struct Region {
    size: f64,
    light: f64,
    red: f64,
    blue: f64,
    edge: f64,
    paper: bool,
}

/// Marks which cells show blank paper: grow regions across gradual change only,
/// and take the largest pale one as the paper.
fn blank_paper(maps: &[Plane; 3], gw: usize, gh: usize) -> Option<Vec<u8>> {
    let n = gw * gh;
    let [r, g, b] = maps;
    let mut light = vec![0f32; n];
    let mut red = vec![0f32; n];
    let mut blue = vec![0f32; n];
    for p in 0..n {
        light[p] = (luminance(r[p] as f64, g[p] as f64, b[p] as f64) + 1.0) as f32;
        red[p] = (r[p] as f64 / light[p] as f64) as f32;
        blue[p] = (b[p] as f64 / light[p] as f64) as f32;
    }
    let ratio = |p: usize, q: usize| (light[p] as f64).min(light[q] as f64) / (light[p] as f64).max(light[q] as f64);
    // A printed edge blurred by the camera is a short ramp with flat colour on
    // both sides. A shadow's edge is wider and has no such step.
    let step = |p: usize, q: usize| {
        let d = q as isize - p as isize;
        let a = p as isize - d;
        let b = q as isize + d;
        let (aa, bb) = (a - d, b + d);
        if aa < 0 || bb < 0 || aa >= n as isize || bb >= n as isize {
            return false;
        }
        if d.abs() == 1 && aa / gw as isize != bb / gw as isize {
            return false;
        }
        let (a, b, aa, bb) = (a as usize, b as usize, aa as usize, bb as usize);
        ratio(a, b) < 0.89 && ratio(aa, a) > 0.965 && ratio(b, bb) > 0.965
    };
    let gap = |m: &[f32], p: usize, q: usize| (m[p] as f64 - m[q] as f64).abs();
    let alike = |p: usize, q: usize| ratio(p, q) > 0.885 && gap(&red, p, q) < 0.05 && gap(&blue, p, q) < 0.05 && !step(p, q);

    let mut region = vec![usize::MAX; n];
    let mut regions: Vec<Region> = Vec::new();
    let mut stack = Vec::new();
    for start in 0..n {
        if region[start] != usize::MAX {
            continue;
        }
        let id = regions.len();
        let mut found = Region { size: 0.0, light: 0.0, red: 0.0, blue: 0.0, edge: 0.0, paper: false };
        region[start] = id;
        stack.push(start);
        while let Some(p) = stack.pop() {
            let (x, y) = (p % gw, p / gw);
            found.size += 1.0;
            found.light += light[p] as f64;
            found.red += red[p] as f64;
            found.blue += blue[p] as f64;
            if x == 0 || y == 0 || x == gw - 1 || y == gh - 1 {
                found.edge += 1.0;
            }
            for q in neighbours(p, gw, gh).into_iter().flatten() {
                if region[q] == usize::MAX && alike(p, q) {
                    region[q] = id;
                    stack.push(q);
                }
            }
        }
        found.light /= found.size;
        found.red /= found.size;
        found.blue /= found.size;
        regions.push(found);
    }

    // Paper is pale and nearly colourless (allowing for a warm lamp), and it is
    // among the brightest things on the sheet.
    let bright = sorted(&light)[(n as f64 * 0.95).floor() as usize] as f64;
    let pale = |x: &Region| {
        x.red < 1.34 && x.red > 0.74 && x.blue > 0.68 && x.blue < 1.36 && x.light > (bright * 0.55).max(70.0)
    };
    let mut main: Option<&Region> = None;
    for x in regions.iter().filter(|x| pale(x)) {
        if main.is_none_or(|best| x.size * x.light > best.size * best.light) {
            main = Some(x);
        }
    }
    let (main_at, main_red, main_blue, main_light) = match main {
        Some(m) if m.size >= n as f64 * 0.06 => (m as *const Region, m.red, m.blue, m.light),
        _ => return None,
    };
    for x in regions.iter_mut() {
        let same_hue = (x.red - main_red).abs() < 0.07 && (x.blue - main_blue).abs() < 0.07;
        x.paper = std::ptr::eq(x, main_at)
            // White areas fenced off by a frame.
            || (same_hue && x.light > main_light * 0.93 && x.light < main_light * 1.12)
            // A hard-edged shadow: it comes in from the side of the page and keeps the paper's hue.
            || (same_hue && x.edge > 8.0 && x.size > n as f64 * 0.015 && x.light > main_light * 0.3 && x.light < main_light);
    }
    // Soft transitions can lead into tinted areas; hold every cell to the paper's own tint.
    Some(
        (0..n)
            .map(|p| {
                u8::from(
                    regions[region[p]].paper
                        && (red[p] as f64 - main_red).abs() < 0.085
                        && (blue[p] as f64 - main_blue).abs() < 0.085,
                )
            })
            .collect(),
    )
}

/// Carries the light measured on blank paper smoothly across everything else.
fn fill_in(maps: &mut [Plane; 3], known: &[u8], gw: usize, gh: usize) {
    let mut have = known.to_vec();
    // First from the rim of each hole inwards…
    let mut left = have.iter().filter(|&&v| v == 0).count();
    let mut reached = Vec::new();
    while left > 0 {
        reached.clear();
        for p in 0..gw * gh {
            if have[p] != 0 {
                continue;
            }
            let mut count = 0u32;
            let mut sum = [0.0f64; 3];
            for q in neighbours(p, gw, gh).into_iter().flatten() {
                if have[q] == 0 {
                    continue;
                }
                count += 1;
                for c in 0..3 {
                    sum[c] += maps[c][q] as f64;
                }
            }
            if count == 0 {
                continue;
            }
            for c in 0..3 {
                maps[c][p] = (sum[c] / count as f64) as f32;
            }
            reached.push(p);
        }
        if reached.is_empty() {
            break;
        }
        for &p in &reached {
            have[p] = 1;
        }
        left -= reached.len();
    }
    // …then relax until the filled parts are smooth.
    let holes: Vec<usize> = (0..known.len()).filter(|&p| known[p] == 0).collect();
    for _ in 0..120 {
        for &p in &holes {
            let (x, y) = (p % gw, p / gw);
            for m in maps.iter_mut() {
                let at = |q: bool, i: usize| if q { m[i] as f64 } else { m[p] as f64 };
                let sum = at(x > 0, p.wrapping_sub(1))
                    + at(x < gw - 1, p + 1)
                    + at(y > 0, p.wrapping_sub(gw))
                    + at(y < gh - 1, p + gw);
                m[p] = (sum / 4.0) as f32;
            }
        }
    }
}

struct Light {
    maps: [Plane; 3],
    gw: usize,
    gh: usize,
    cell: usize,
}

/// The colour of the light on the paper, over a coarse grid.
fn paper(image: &Image) -> Option<Light> {
    let cell = (round(image.width.max(image.height) as f64 / 220.0) as usize).max(6);
    let (gw, gh) = (image.width.div_ceil(cell), image.height.div_ceil(cell));
    // Close over thick print and rules before looking for edges.
    let mut maps = cell_colours(image, cell, gw, gh).map(|g| filter2d(&filter2d(&g, gw, gh, 2, highest), gw, gh, 2, lowest));
    let known = blank_paper(&maps, gw, gh)?;
    // Cells touching print are half print; don't measure light from them.
    let mut sure = known.clone();
    for p in 0..gw * gh {
        if known[p] != 0 && neighbours(p, gw, gh).into_iter().flatten().any(|q| known[q] == 0) {
            sure[p] = 0;
        }
    }
    let from = if sure.iter().any(|&v| v != 0) { &sure } else { &known };
    fill_in(&mut maps, from, gw, gh);
    Some(Light { maps: maps.map(|m| filter2d(&m, gw, gh, 1, average)), gw, gh, cell })
}

/// For pictures with no blank paper to judge the light by: the whole image as a
/// fraction of one overall white, so nothing changes colour.
fn plain(image: &Image) -> [Plane; 3] {
    let data = &image.data;
    let mut bins = [0u32; 256];
    let mut n = 0u32;
    for i in (0..data.len()).step_by(4 * 11) {
        bins[data[i].max(data[i + 1]).max(data[i + 2]) as usize] += 1;
        n += 1;
    }
    let mut left = n as f64 * 0.01;
    let mut white = 255usize;
    while white > 160 {
        left -= bins[white] as f64;
        if left <= 0.0 {
            break;
        }
        white -= 1;
    }
    let size = image.width * image.height;
    let mut out = [vec![0f32; size], vec![0f32; size], vec![0f32; size]];
    for (p, pixel) in data.chunks_exact(4).enumerate() {
        for c in 0..3 {
            out[c][p] = (pixel[c] as f64 / white as f64) as f32;
        }
    }
    out
}

/// Every pixel as a fraction of the paper behind it: 1 is blank paper.
fn flatten(image: &Image) -> Option<[Plane; 3]> {
    let (width, height) = (image.width, image.height);
    let Light { maps, gw, gh, cell } = paper(image)?;
    // Never brighten anything by much more than the paper itself needed.
    let level = sorted(&maps[1])[(maps[1].len() as f64 * 0.9).floor() as usize] as f64;
    let floor = (level * 0.4).max(24.0);
    let size = width * height;
    let mut out = [vec![0f32; size], vec![0f32; size], vec![0f32; size]];
    let place = |i: usize, cells: usize| ((i as f64 + 0.5) / cell as f64 - 0.5).min(cells as f64 - 1.001).max(0.0);
    let mut xs = vec![0usize; width];
    let mut xf = vec![0f32; width];
    for x in 0..width {
        let g = place(x, gw);
        xs[x] = g as usize;
        xf[x] = (g - xs[x] as f64) as f32;
    }
    for y in 0..height {
        let g = place(y, gh);
        let y0 = g as usize;
        let fy = g - y0 as f64;
        let y1 = (gh - 1).min(y0 + 1);
        for c in 0..3 {
            let (above, below) = (&maps[c][y0 * gw..(y0 + 1) * gw], &maps[c][y1 * gw..(y1 + 1) * gw]);
            let to = &mut out[c][y * width..(y + 1) * width];
            for x in 0..width {
                let x0 = xs[x];
                let x1 = (gw - 1).min(x0 + 1);
                let fx = xf[x] as f64;
                let top = above[x0] as f64 * (1.0 - fx) + above[x1] as f64 * fx;
                let bottom = below[x0] as f64 * (1.0 - fx) + below[x1] as f64 * fx;
                let paper = top * (1.0 - fy) + bottom * fy;
                to[x] = (image.data[(y * width + x) * 4 + c] as f64 / floor.max(paper)) as f32;
            }
        }
    }
    Some(out)
}

/// How dark the darkest ink is, so it can be taken to true black.
fn ink_level(r: &[f32], g: &[f32], b: &[f32]) -> f64 {
    let mut bins = [0u32; 128];
    let mut n = 0u32;
    for p in (0..r.len()).step_by(7) {
        let i = (luminance(r[p] as f64, g[p] as f64, b[p] as f64) * 100.0) as i32;
        bins[i.clamp(0, 127) as usize] += 1;
        n += 1;
    }
    let mut left = n as f64 * 0.006;
    let mut i = 0usize;
    while i < 127 {
        left -= bins[i] as f64;
        if left <= 0.0 {
            break;
        }
        i += 1;
    }
    (i as f64 / 100.0).min(0.42)
}

/// Sharpens the edges of the print, which perspective and focus soften. Works in
/// place, keeping only the two rows as they were before (a phone's memory is
/// small, and a second whole plane is tens of megabytes).
fn sharpen(channel: &mut [f32], w: usize, h: usize, amount: f64) {
    if w < 3 || h < 3 {
        return;
    }
    let mut above = channel[..w].to_vec();
    let mut row = vec![0f32; w];
    for y in 1..h - 1 {
        row.copy_from_slice(&channel[y * w..(y + 1) * w]);
        let (done, rest) = channel.split_at_mut((y + 1) * w);
        let (current, below) = (&mut done[y * w..], &rest[..w]);
        for x in 1..w - 1 {
            let v = |line: &[f32], i: usize| line[i] as f64;
            let soft = ((v(&above, x - 1) + 2.0 * v(&above, x) + v(&above, x + 1)
                + 2.0 * v(&row, x - 1) + 4.0 * v(&row, x) + 2.0 * v(&row, x + 1)
                + v(below, x - 1) + 2.0 * v(below, x) + v(below, x + 1))
                / 16.0) as f32;
            current[x] = (row[x] as f64 + (row[x] as f64 - soft as f64) * amount) as f32;
        }
        std::mem::swap(&mut above, &mut row);
    }
}

fn lightness(r: &[f32], g: &[f32], b: &[f32]) -> Plane {
    (0..r.len()).map(|p| luminance(r[p] as f64, g[p] as f64, b[p] as f64) as f32).collect()
}

/// A careful improvement for anything that isn't ink on pale paper.
fn gentle(image: Image, gray: bool) -> Image {
    let (width, height) = (image.width, image.height);
    let channels = plain(&image);
    drop(image); // the picture is all in the channels now
    let mut sharp = lightness(&channels[0], &channels[1], &channels[2]);
    sharpen(&mut sharp, width, height, 0.5);
    let mut data = vec![255u8; width * height * 4];
    for (p, pixel) in data.chunks_exact_mut(4).enumerate() {
        let before = luminance(channels[0][p] as f64, channels[1][p] as f64, channels[2][p] as f64) as f32;
        let lift = sharp[p] as f64 - before as f64;
        for c in 0..3 {
            let value = if gray { sharp[p] as f64 } else { channels[c][p] as f64 + lift };
            pixel[c] = byte(255.0 * value);
        }
    }
    Image { data, width, height }
}

fn colour(image: Image, gray: bool) -> (Image, u32) {
    let (width, height) = (image.width, image.height);
    let Some([r, g, b]) = flatten(&image) else {
        return (gentle(image, gray), KEPT_COLOURS);
    };
    drop(image); // not needed again, and it is as big as the result
    let black = ink_level(&r, &g, &b);
    let span = WHITE - black;
    let mut sharp = lightness(&r, &g, &b);
    sharpen(&mut sharp, width, height, 0.9);
    let mut data = vec![255u8; width * height * 4];
    // A gentle curve darkens thin strokes without clogging the letters.
    let curve: Vec<f32> = (0..=1024).map(|i| ((i as f64 / 1024.0).powf(1.55) * 255.0) as f32).collect();
    let tone = |v: f64| {
        let i = if v <= 0.0 { 0 } else if v >= 1.0 { 1024 } else { (v * 1024.0) as usize };
        curve[i] as f64
    };
    for (p, pixel) in data.chunks_exact_mut(4).enumerate() {
        let before = luminance(r[p] as f64, g[p] as f64, b[p] as f64) as f32;
        let lift = sharp[p] as f64 - before as f64;
        let y = tone((sharp[p] as f64 - black) / span);
        if gray {
            pixel[..3].fill(byte(y));
        } else {
            // Keep coloured ink coloured, but let near-white paper be pure white.
            let ink = [r[p] as f64, g[p] as f64, b[p] as f64];
            let vivid = ink[0].max(ink[1]).max(ink[2]) - ink[0].min(ink[1]).min(ink[2]);
            let keep = if vivid < 0.07 { 0.0 } else { ((vivid - 0.07) * 9.0).min(1.25) };
            for c in 0..3 {
                pixel[c] = byte(y + (tone((ink[c] + lift - black) / span) - y) * keep);
            }
        }
    }
    (Image { data, width, height }, 0)
}

/// Black ink on white, judged against each neighbourhood (Sauvola).
fn black_and_white(image: Image) -> Image {
    let (width, height) = (image.width, image.height);
    let [r, g, b] = flatten(&image).unwrap_or_else(|| plain(&image));
    drop(image);
    let mut light: Plane = (0..width * height)
        .map(|p| luminance(r[p] as f64, g[p] as f64, b[p] as f64).min(1.05) as f32)
        .collect();
    let black = ink_level(&r, &g, &b);
    drop((r, g, b)); // a phone's memory is small
    sharpen(&mut light, width, height, 0.8);
    let reach = (round(width.max(height) as f64 / 110.0) as usize).max(8);
    let solid = black + (WHITE - black) * 0.45; // unmistakably ink, even inside large dark areas
    // Running totals over the picture (an integral image), added up exactly as in
    // the JavaScript, but keeping only the rows the window still reaches.
    let (w1, rows) = (width + 1, 2 * reach + 2);
    let mut sum = vec![0f64; w1 * rows];
    let mut squares = vec![0f64; w1 * rows];
    let slot = |row: usize| (row % rows) * w1;
    let mut filled = 0;
    let mut data = vec![255u8; width * height * 4];
    for y in 0..height {
        let (y0, y1) = (y.saturating_sub(reach), height.min(y + reach + 1));
        while filled < y1 {
            let (from, to) = (slot(filled), slot(filled + 1));
            let (mut s, mut q) = (0.0f64, 0.0f64);
            for x in 0..width {
                let v = light[filled * width + x] as f64;
                s += v;
                q += v * v;
                sum[to + x + 1] = sum[from + x + 1] + s;
                squares[to + x + 1] = squares[from + x + 1] + q;
            }
            filled += 1;
        }
        let (top, bottom) = (slot(y0), slot(y1));
        for x in 0..width {
            let p = y * width + x;
            let (x0, x1) = (x.saturating_sub(reach), width.min(x + reach + 1));
            let n = ((x1 - x0) * (y1 - y0)) as f64;
            let over = |t: &[f64]| (t[bottom + x1] - t[top + x1] - t[bottom + x0] + t[top + x0]) / n;
            let mean = over(&sum);
            let variance = over(&squares) - mean * mean;
            let limit = mean * (1.0 + 0.11 * (variance.max(0.0).sqrt() / 0.4 - 1.0));
            let v = light[p] as f64;
            if v < solid || (v < limit && v < 0.82) {
                data[p * 4..p * 4 + 3].fill(0);
            }
        }
    }
    drop(light);
    despeckle(&mut data, width, height);
    Image { data, width, height }
}

/// Removes lone dots left by camera noise.
fn despeckle(data: &mut [u8], w: usize, h: usize) {
    let smallest = (round((w * h) as f64 / 900000.0) as usize).max(3);
    let mut seen = vec![false; w * h];
    let mut stack = Vec::new();
    let mut blob = Vec::new();
    for start in 0..w * h {
        if seen[start] || data[start * 4] != 0 {
            continue;
        }
        seen[start] = true;
        stack.push(start);
        blob.clear();
        let mut size = 0usize;
        while let Some(p) = stack.pop() {
            size += 1;
            if size <= smallest {
                blob.push(p);
            }
            let x = p % w;
            let around = [
                (x > 0).then(|| p - 1),
                (x < w - 1).then(|| p + 1),
                (p >= w).then(|| p - w),
                (p + w < w * h).then(|| p + w),
            ];
            for n in around.into_iter().flatten() {
                if !seen[n] && data[n * 4] == 0 {
                    seen[n] = true;
                    stack.push(n);
                }
            }
        }
        if size < smallest {
            for &p in &blob {
                data[p * 4..p * 4 + 3].fill(255);
            }
        }
    }
}

/// Whitens dark slivers of desk left along the very edge of a cropped page.
fn clean_rim(out: &mut Image) {
    let (width, height) = (out.width as isize, out.height as isize);
    let data = &mut out.data;
    let reach = (round(width.max(height) as f64 * 0.006) as isize).max(3);
    let total = width * height;
    // Outside the picture reads as not dark, as in JavaScript.
    let dark = |data: &[u8], p: isize| {
        p >= 0 && p < total && {
            let i = p as usize * 4;
            data[i] as u32 + data[i + 1] as u32 + (data[i + 2] as u32) < 560
        }
    };
    let mut sweep = |start: isize, inward: isize, along: isize, count: isize| {
        for k in 0..count {
            // Only what is joined to the edge, so print near the margin is left alone.
            let mut last = -1;
            for d in 0..reach {
                if dark(data, start + k * along + d * inward) {
                    last = d;
                }
            }
            if last < 0 || !dark(data, start + k * along) {
                continue;
            }
            for d in 0..=(reach - 1).min(last + 2) {
                let p = start + k * along + d * inward;
                if p >= 0 && p < total {
                    data[p as usize * 4..p as usize * 4 + 3].fill(255);
                }
            }
        }
    };
    sweep(0, width, 1, width);
    sweep((height - 1) * width, -width, 1, width);
    sweep(0, 1, width, height);
    sweep(width - 1, -1, width, height);
}

/// `cropped`: whether the image was cut out of a larger photo.
pub fn enhance(image: Image, mode: Mode, cropped: bool) -> (Image, u32) {
    let (mut out, flags) = match mode {
        Mode::Bw => (black_and_white(image), BILEVEL),
        _ => colour(image, mode == Mode::Gray),
    };
    if cropped {
        clean_rim(&mut out);
    }
    (out, flags)
}
