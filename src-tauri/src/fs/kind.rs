use encoding_rs::Encoding;
use std::path::Path;

pub const LARGE_FILE_THRESHOLD: u64 = 20 * 1024 * 1024; // 20 MB

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetectedKind {
    Text,
    Image,
    Binary,
    Large,
}

pub fn image_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "svg" => Some("image/svg+xml"),
        "webp" => Some("image/webp"),
        "ico" => Some("image/x-icon"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

pub fn is_svg(path: &Path) -> bool {
    path.extension()
        .map(|e| e.to_string_lossy().eq_ignore_ascii_case("svg"))
        .unwrap_or(false)
}

pub fn is_binary_sample(sample: &[u8]) -> bool {
    // UTF-16 BOM files legitimately contain NUL bytes
    if let Some((enc, _)) = Encoding::for_bom(sample) {
        if enc == encoding_rs::UTF_16LE || enc == encoding_rs::UTF_16BE {
            return false;
        }
    }
    let check_len = sample.len().min(8192);
    sample[..check_len].contains(&0)
}

pub fn detect_kind(path: &Path, size: u64, sample: &[u8], force_text: bool) -> DetectedKind {
    if !force_text && image_mime(path).is_some() {
        return DetectedKind::Image;
    }
    if size > LARGE_FILE_THRESHOLD {
        if is_binary_sample(sample) {
            return DetectedKind::Binary;
        }
        return DetectedKind::Large;
    }
    if !force_text && is_binary_sample(sample) {
        return DetectedKind::Binary;
    }
    DetectedKind::Text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_detection_handles_nul_and_utf16() {
        assert!(is_binary_sample(&[0x89, 0x50, 0x4E, 0x47, 0x00, 0x01]));
        assert!(!is_binary_sample(&[0xFF, 0xFE, b'a', 0x00, b'b', 0x00]));
        assert!(!is_binary_sample(b"plain utf8 text\n"));
    }

    #[test]
    fn image_detection_works() {
        assert_eq!(image_mime(Path::new("logo.PNG")), Some("image/png"));
        assert_eq!(image_mime(Path::new("icon.svg")), Some("image/svg+xml"));
        assert_eq!(image_mime(Path::new("main.rs")), None);
    }
}
