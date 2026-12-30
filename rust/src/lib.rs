//! The scanner's image work, compiled to WebAssembly. Each function mirrors one
//! in js/scan and must give the same result (see tests/parity.mjs); js/scan/rust.js
//! is the other side of this boundary.

mod detect;
mod enhance;
mod pixels;
mod warp;

/// RGBA, row by row.
pub struct Image {
    pub data: Vec<u8>,
    pub width: usize,
    pub height: usize,
}

/// `Math.round`: halves go up, unlike `f64::round`.
pub fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// What assigning to a `Uint8ClampedArray` does.
pub fn byte(x: f64) -> u8 {
    x.clamp(0.0, 255.0).round_ties_even() as u8
}

/// Room for the caller to put a picture in.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()) as *mut u8
}

/// # Safety
/// `ptr` and `len` must come from `alloc` or from a result, and be freed once.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
}

/// Takes over a picture the caller wrote into `alloc`ed room.
unsafe fn take(ptr: *mut u8, width: usize, height: usize) -> Image {
    let len = width * height * 4;
    let data = Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)).into_vec();
    Image { data, width, height }
}

static mut RESULT: [u32; 4] = [0; 4];

/// Passes a picture to the caller: pointer, width, height, flags. The caller
/// frees the pixels with `dealloc`.
fn hand_over(image: Image, flags: u32) -> *const u32 {
    let (width, height) = (image.width as u32, image.height as u32);
    let data = Box::into_raw(image.data.into_boxed_slice()) as *mut u8;
    // The module runs on one thread, and the caller reads this before calling again.
    unsafe {
        let result = &raw mut RESULT;
        *result = [data as u32, width, height, flags];
        result as *const u32
    }
}

/// # Safety
/// `ptr` must be an `alloc` of `width * height * 4` bytes; it is consumed.
#[no_mangle]
pub unsafe extern "C" fn shrink(ptr: *mut u8, width: usize, height: usize, max_side: usize) -> *const u32 {
    hand_over(pixels::shrink(&take(ptr, width, height), max_side), 0)
}

/// # Safety
/// As `shrink`.
#[no_mangle]
pub unsafe extern "C" fn turn(ptr: *mut u8, width: usize, height: usize, degrees: i32) -> *const u32 {
    hand_over(pixels::turn(&take(ptr, width, height), degrees), 0)
}

/// Corners are TL, TR, BR, BL as fractions of the picture. Flags: the paper's
/// shape (0 none, 1 A4, 2 Letter).
///
/// # Safety
/// As `shrink`.
#[no_mangle]
pub unsafe extern "C" fn straighten(
    ptr: *mut u8, width: usize, height: usize,
    x0: f64, y0: f64, x1: f64, y1: f64, x2: f64, y2: f64, x3: f64, y3: f64,
    max_side: usize,
) -> *const u32 {
    let corners = [[x0, y0], [x1, y1], [x2, y2], [x3, y3]];
    let (flat, paper) = warp::straighten(&take(ptr, width, height), corners, max_side);
    hand_over(flat, paper as u32)
}

/// Mode: 0 colour, 1 gray, 2 black and white. Flags: 1 bilevel, 2 colours kept.
///
/// # Safety
/// As `shrink`.
#[no_mangle]
pub unsafe extern "C" fn enhance(ptr: *mut u8, width: usize, height: usize, mode: u32, cropped: u32) -> *const u32 {
    let mode = match mode {
        1 => enhance::Mode::Gray,
        2 => enhance::Mode::Bw,
        _ => enhance::Mode::Auto,
    };
    let (out, flags) = enhance::enhance(&take(ptr, width, height), mode, cropped != 0);
    hand_over(out, flags)
}

static mut FOUND: [f64; 12] = [0.0; 12];

/// Returns twelve numbers: the four corners (x, y), confidence, open sides,
/// share of paper, and whether it is a camera photo.
///
/// # Safety
/// As `shrink`.
#[no_mangle]
pub unsafe extern "C" fn find_document(ptr: *mut u8, width: usize, height: usize) -> *const f64 {
    let found = detect::find_document(&take(ptr, width, height));
    let [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = found.corners;
    let photo = f64::from(u8::from(found.photo));
    let out = &raw mut FOUND;
    *out = [x0, y0, x1, y1, x2, y2, x3, y3, found.confidence, found.open as f64, found.paper, photo];
    out as *const f64
}
