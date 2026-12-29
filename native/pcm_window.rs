//! Per-window storage. Instantiate a fresh module for each accepted request,
//! so cancellation and overlapping reads never alias a previous audio buffer.
//! rustc --edition 2021 --target wasm32-unknown-unknown --crate-type cdylib -O -C strip=symbols native/pcm_window.rs -o lib/pcm_window.wasm
#![no_std]

const LIMIT: usize = 30 * 16_000;
#[no_mangle]
pub static mut PCM: [f32; LIMIT] = [0.0; LIMIT];

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub extern "C" fn mean_square(bytes: usize) -> f64 {
    if bytes == 0 || bytes > LIMIT * 4 || bytes % 4 != 0 {
        return -1.0;
    }
    // SAFETY: single-threaded Wasm, no imported callbacks during the scan,
    // fixed-size aligned storage, byte count checked above.
    let samples = unsafe {
        core::slice::from_raw_parts(core::ptr::addr_of!(PCM).cast::<f32>(), bytes / 4)
    };
    let mut sum = 0.0;
    for &sample in samples {
        if !sample.is_finite() {
            return -1.0;
        }
        let value = f64::from(sample);
        sum += value * value;
    }
    sum / samples.len() as f64
}
