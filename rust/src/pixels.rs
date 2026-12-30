//! js/scan/pixels.js
use crate::{byte, round, Image};

/// Area-averaged reduction so that the longer side is at most `max_side`.
pub fn shrink(image: &Image, max_side: usize) -> Image {
    let (sw, sh) = (image.width, image.height);
    let scale = (max_side as f64 / sw.max(sh) as f64).min(1.0);
    let width = (round(sw as f64 * scale) as usize).max(1);
    let height = (round(sh as f64 * scale) as usize).max(1);
    let mut sums = vec![0u64; width * height * 3];
    let mut counts = vec![0u32; width * height];
    let column: Vec<usize> = (0..sw).map(|x| (x * width / sw).min(width - 1)).collect();
    for (y, line) in image.data.chunks_exact(sw * 4).enumerate() {
        let row = (y * height / sh).min(height - 1) * width;
        for (x, pixel) in line.chunks_exact(4).enumerate() {
            let at = row + column[x];
            for c in 0..3 {
                sums[at * 3 + c] += pixel[c] as u64;
            }
            counts[at] += 1;
        }
    }
    let mut data = vec![255u8; width * height * 4];
    for (p, pixel) in data.chunks_exact_mut(4).enumerate() {
        for c in 0..3 {
            pixel[c] = byte(sums[p * 3 + c] as f64 / counts[p] as f64);
        }
    }
    Image { data, width, height }
}

/// Quarter-turns clockwise.
pub fn turn(image: &Image, degrees: i32) -> Image {
    let quarter = (degrees / 90).rem_euclid(4);
    let (w, h) = (image.width, image.height);
    let (width, height) = if quarter == 1 || quarter == 3 { (h, w) } else { (w, h) };
    let mut data = vec![0u8; width * height * 4];
    for y in 0..h {
        for x in 0..w {
            let at = match quarter {
                1 => x * width + (h - 1 - y),
                2 => (h - 1 - y) * width + (w - 1 - x),
                3 => (w - 1 - x) * width + y,
                _ => y * width + x,
            };
            data[at * 4..at * 4 + 4].copy_from_slice(&image.data[(y * w + x) * 4..(y * w + x) * 4 + 4]);
        }
    }
    Image { data, width, height }
}
