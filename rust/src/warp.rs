//! js/scan/warp.js
use crate::{byte, round, Image};
use core::arch::wasm32::*;

const A4: f64 = 210.0 / 297.0;
const LETTER: f64 = 8.5 / 11.0;

#[derive(Clone, Copy, PartialEq)]
pub enum Paper {
    None,
    A4,
    Letter,
}

type Point = [f64; 2];

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn distance(a: Point, b: Point) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

/// Width / height of the real rectangle whose corners appear in the photo.
fn true_aspect([tl, tr, br, bl]: [Point; 4], width: f64, height: f64) -> f64 {
    let across = (distance(tl, tr) + distance(bl, br)) / 2.0;
    let down = (distance(tl, bl) + distance(tr, br)) / 2.0;
    let flat = across / down;
    let (u, v) = (width / 2.0, height / 2.0);
    let [m1, m2, m3, m4] = [tl, tr, bl, br].map(|[x, y]| [x - u, y - v, 1.0]);
    let k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
    let k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
    let n2 = [0, 1, 2].map(|i| k2 * m2[i] - m1[i]);
    let n3 = [0, 1, 2].map(|i| k3 * m3[i] - m1[i]);
    if n2[2].abs() < 1e-4 || n3[2].abs() < 1e-4 {
        return flat;
    }
    let squared = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
    let size = width.max(height);
    let (low, high) = (size * 0.45, size * 2.5);
    if !(squared > low * low && squared < high * high) {
        return flat;
    }
    let length = |n: [f64; 3]| n[0] * n[0] / squared + n[1] * n[1] / squared + n[2] * n[2];
    let aspect = (length(n2) / length(n3)).sqrt();
    if aspect > flat * 0.6 && aspect < flat * 1.6 {
        aspect
    } else {
        flat
    }
}

/// Snaps a near miss to a standard paper shape.
fn paper_shape(aspect: f64) -> (f64, Paper) {
    let portrait = aspect <= 1.0;
    let ratio = if portrait { aspect } else { 1.0 / aspect };
    for (paper, standard) in [(Paper::A4, A4), (Paper::Letter, LETTER)] {
        if (ratio - standard).abs() < standard * 0.033 {
            return (if portrait { standard } else { 1.0 / standard }, paper);
        }
    }
    (aspect, Paper::None)
}

/// The 3×3 mapping from a width×height rectangle onto the four corners.
fn mapping(corners: [Point; 4], width: f64, height: f64) -> [f64; 8] {
    let source = [[0.0, 0.0], [width, 0.0], [width, height], [0.0, height]];
    let mut rows = [[0.0f64; 9]; 8];
    for (i, [x, y]) in source.into_iter().enumerate() {
        let [bx, by] = corners[i];
        rows[i * 2] = [x, y, 1.0, 0.0, 0.0, 0.0, -bx * x, -bx * y, bx];
        rows[i * 2 + 1] = [0.0, 0.0, 0.0, x, y, 1.0, -by * x, -by * y, by];
    }
    for col in 0..8 {
        let mut pivot = col;
        for r in col + 1..8 {
            if rows[r][col].abs() > rows[pivot][col].abs() {
                pivot = r;
            }
        }
        rows.swap(col, pivot);
        for r in 0..8 {
            if r == col {
                continue;
            }
            let f = rows[r][col] / rows[col][col];
            for c in col..9 {
                rows[r][c] -= f * rows[col][c];
            }
        }
    }
    std::array::from_fn(|i| rows[i][8] / rows[i][i])
}

/// `corners` are TL, TR, BR, BL as fractions of the image; `max_side` limits the
/// result's longest side.
pub fn straighten(image: &Image, corners: [Point; 4], max_side: usize) -> (Image, Paper) {
    let (sw, sh) = (image.width as f64, image.height as f64);
    let whole = corners.iter().enumerate().all(|(i, [x, y])| {
        (x - [0.0, 1.0, 1.0, 0.0][i]).abs() < 0.002 && (y - [0.0, 0.0, 1.0, 1.0][i]).abs() < 0.002
    });
    let points = corners.map(|[x, y]| [x * sw, y * sh]);
    let (mut aspect, mut paper) = paper_shape(if whole { sw / sh } else { true_aspect(points, sw, sh) });
    // An uncut picture keeps its own proportions; it only counts as A4 or
    // Letter if it already is that shape.
    if whole {
        if (aspect - sw / sh).abs() > 0.004 * aspect {
            paper = Paper::None;
        }
        aspect = sw / sh;
    }
    let [tl, tr, br, bl] = points;
    let across = distance(tl, tr).max(distance(bl, br));
    let down = distance(tl, bl).max(distance(tr, br));
    let mut tall = down.max(across / aspect);
    let mut wide = tall * aspect;
    let fit = (max_side as f64 / wide.max(tall)).min(1.0);
    wide = round(wide * fit).max(1.0);
    tall = round(tall * fit).max(1.0);
    let (width, height) = (wide as usize, tall as usize);
    // A hair inside the outline, so no sliver of desk shows along the edges.
    let inset = if whole { 0.0 } else { 0.0025 };
    let centre = [(tl[0] + tr[0] + br[0] + bl[0]) / 4.0, (tl[1] + tr[1] + br[1] + bl[1]) / 4.0];
    let h = mapping(points.map(|[x, y]| [x + (centre[0] - x) * inset, y + (centre[1] - y) * inset]), wide, tall);

    // Every read below is inside the picture only if it is at least 2×2.
    let inside = image.width >= 2 && image.height >= 2;
    let data = &image.data;
    // Reading past the end gives NaN, as it does in JavaScript (1-pixel pictures).
    let at = |i: usize| data.get(i).map_or(f64::NAN, |&v| v as f64);
    let (max_u, max_v) = (sw - 1.001, sh - 1.001);
    let stride = image.width * 4;
    let mut out = vec![255u8; width * height * 4];
    for (y, line) in out.chunks_exact_mut(width * 4).enumerate() {
        let cy = y as f64 + 0.5;
        let mut px = h[0] * 0.5 + h[1] * cy + h[2];
        let mut py = h[3] * 0.5 + h[4] * cy + h[5];
        let mut pz = h[6] * 0.5 + h[7] * cy + 1.0;
        for pixel in line.chunks_exact_mut(4) {
            let mut u = px / pz - 0.5;
            let mut v = py / pz - 0.5;
            u = if u < 0.0 { 0.0 } else if u > max_u { max_u } else { u };
            v = if v < 0.0 { 0.0 } else if v > max_v { max_v } else { v };
            let (u0, v0) = (u as i32, v as i32);
            let (fu, fv) = (u - u0 as f64, v - v0 as f64);
            let a = (v0 as usize * image.width + u0 as usize) * 4;
            if inside {
                // SAFETY: u0 ≤ width−2 and v0 ≤ height−2, so all four pixels exist.
                unsafe { blend(data.as_ptr().add(a), stride, fu as f32, fv as f32, pixel) };
            } else {
                let (b, c, d) = (a + 4, a + stride, a + stride + 4);
                let (wa, wb, wc, wd) = ((1.0 - fu) * (1.0 - fv), fu * (1.0 - fv), (1.0 - fu) * fv, fu * fv);
                for k in 0..3 {
                    pixel[k] = byte(at(a + k) * wa + at(b + k) * wb + at(c + k) * wc + at(d + k) * wd);
                }
            }
            px += h[0];
            py += h[3];
            pz += h[6];
        }
    }
    (Image { data: out, width, height }, paper)
}

/// Bilinear blend of the 2×2 pixels at `from`, all four channels at once.
///
/// # Safety
/// `from` and `from + stride` must each have eight readable bytes.
#[inline(always)]
unsafe fn blend(from: *const u8, stride: usize, fu: f32, fv: f32, to: &mut [u8]) {
    let load = |p: *const u8| f32x4_convert_i32x4(u32x4_extend_low_u16x8(u16x8_extend_low_u8x16(v128_load32_zero(p as *const u32))));
    let lerp = |a: v128, b: v128, t: v128| f32x4_add(a, f32x4_mul(f32x4_sub(b, a), t));
    let across = f32x4_splat(fu);
    let top = lerp(load(from), load(from.add(4)), across);
    let bottom = lerp(load(from.add(stride)), load(from.add(stride + 4)), across);
    let whole = i32x4_trunc_sat_f32x4(f32x4_nearest(lerp(top, bottom, f32x4_splat(fv))));
    let narrow = i16x8_narrow_i32x4(whole, whole);
    let packed = u32x4_extract_lane::<0>(u8x16_narrow_i16x8(narrow, narrow)) | 0xff00_0000;
    (to.as_mut_ptr() as *mut u32).write_unaligned(packed);
}
