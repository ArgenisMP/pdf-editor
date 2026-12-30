# Rust engine, same screens

## Intent
The owner asked for Folio to be built in Rust, and chose to move the engine to
Rust while keeping the screens. Working reading of why (not confirmed): a faster
app that feels more solid. It is used on a phone.

## Goals
- Rewrite the heavy work in Rust, compiled to WebAssembly, so that the website
  and the Android app both use it.
- Each Rust part replaces the JavaScript one only if it gives matching results
  and is measurably faster or uses less memory.
- The app stays usable after every stage.

## Non-goals
- Rewriting the screens, or a native Rust user interface.
- Changing how scans or edits look.
- Replacing the PDF page renderer (pdf.js), text recognition (Tesseract) or
  Google's scanner in the Android app.

## Anti-goals
- A slower, larger or less capable app that merely contains Rust.
- A feature that worked before and no longer does.

## Constraints
- Static site, no server. Works offline once loaded, on the website and in the APK.
- The user cannot build anything themselves: compiled WebAssembly is committed
  to the repository, so the site and APK need no Rust toolchain to run.
- Old phones: without the WebAssembly part, or if it fails to load, the app
  must still work.

## Approaches
| Approach | Gets | Costs |
|---|---|---|
| Rust engine, same screens (**chosen by the owner**) | Faster heavy work; small, testable steps | Looks the same; gain must be measured |
| Everything in Rust | One language | Every feature rebuilt; Android and PDF tooling less mature |

## Stages
1. **Image clean-up** (page finding, straightening, lighting removal): today
   `js/scan/{detect,warp,enhance,pixels}.js`, about 1,100 lines, with real and
   computer-made test photos to compare against. Affects pictures added from
   the phone and "Clean up scan"; in the APK, camera scans use Google's scanner.
2. **PDF editing** (merge, split, reorder, sign, add and edit text).

Stage 2 gets its own design once stage 1 has shown what Rust is worth here.

## Left to the builder
Crate layout, how JavaScript calls the module, the test harness, and the exact
thresholds for "matching results".
