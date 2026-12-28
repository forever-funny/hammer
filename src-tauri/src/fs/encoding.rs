use crate::error::{AppError, AppResult};
use chardetng::EncodingDetector;
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};

#[derive(Debug, Clone)]
pub struct DecodedText {
    pub text: String,
    pub encoding: String,
    pub has_bom: bool,
    pub eol: String,
}

pub fn detect_eol(text: &str) -> String {
    if text.contains("\r\n") {
        "CRLF".to_string()
    } else {
        "LF".to_string()
    }
}

pub fn normalize_eol_to_lf(text: &str) -> String {
    text.replace("\r\n", "\n")
}

pub fn apply_eol(text: &str, eol: &str) -> String {
    let lf = normalize_eol_to_lf(text);
    if eol.eq_ignore_ascii_case("CRLF") {
        lf.replace('\n', "\r\n")
    } else {
        lf
    }
}

pub fn encoding_from_label(label: &str) -> Option<&'static Encoding> {
    let normalized = label.trim().to_ascii_uppercase();
    match normalized.as_str() {
        "UTF-8" | "UTF8" => Some(UTF_8),
        "UTF-16LE" | "UTF-16" => Some(UTF_16LE),
        "UTF-16BE" => Some(UTF_16BE),
        "GBK" | "GB2312" | "GB18030" => Encoding::for_label(b"gb18030"),
        "SHIFT_JIS" | "SJIS" => Encoding::for_label(b"shift_jis"),
        "ISO-8859-1" | "LATIN1" | "WINDOWS-1252" => Encoding::for_label(b"windows-1252"),
        _ => Encoding::for_label(label.as_bytes()),
    }
}

pub fn canonical_encoding_name(enc: &'static Encoding) -> String {
    let name = enc.name();
    match name {
        "UTF-8" => "UTF-8".to_string(),
        "UTF-16LE" => "UTF-16LE".to_string(),
        "UTF-16BE" => "UTF-16BE".to_string(),
        "GBK" | "gb18030" => "GBK".to_string(),
        other => other.to_string(),
    }
}

pub fn decode_bytes(bytes: &[u8], encoding_override: Option<&str>) -> AppResult<DecodedText> {
    if let Some(label) = encoding_override {
        let enc = encoding_from_label(label).ok_or_else(|| {
            AppError::new("UNSUPPORTED_ENCODING", format!("不支持的编码: {label}"))
        })?;
        let (stripped, has_bom) = strip_bom_for_encoding(bytes, enc);
        let (cow, _, _) = enc.decode(stripped);
        let raw = cow.into_owned();
        let eol = detect_eol(&raw);
        return Ok(DecodedText {
            text: normalize_eol_to_lf(&raw),
            encoding: canonical_encoding_name(enc),
            has_bom,
            eol,
        });
    }

    // 1. Check BOM first
    if let Some((enc, bom_len)) = Encoding::for_bom(bytes) {
        let (cow, _, _) = enc.decode(&bytes[bom_len..]);
        let raw = cow.into_owned();
        let eol = detect_eol(&raw);
        return Ok(DecodedText {
            text: normalize_eol_to_lf(&raw),
            encoding: canonical_encoding_name(enc),
            has_bom: true,
            eol,
        });
    }

    // 2. Check UTF-8 validity on first 64KB (or full buffer if valid UTF-8)
    let sample_len = bytes.len().min(65536);
    if std::str::from_utf8(bytes).is_ok()
        || (sample_len < bytes.len() && is_valid_utf8_prefix(&bytes[..sample_len]))
    {
        let (cow, _, had_errors) = UTF_8.decode(bytes);
        if !had_errors {
            let raw = cow.into_owned();
            let eol = detect_eol(&raw);
            return Ok(DecodedText {
                text: normalize_eol_to_lf(&raw),
                encoding: "UTF-8".to_string(),
                has_bom: false,
                eol,
            });
        }
    }

    // 3. Guess via chardetng (with Chinese/CJK hint)
    let mut detector = EncodingDetector::new();
    detector.feed(&bytes[..sample_len], sample_len == bytes.len());
    let guessed = detector.guess(Some(b"cn"), true);
    let (cow, _, _) = guessed.decode(bytes);
    let raw = cow.into_owned();
    let eol = detect_eol(&raw);
    Ok(DecodedText {
        text: normalize_eol_to_lf(&raw),
        encoding: canonical_encoding_name(guessed),
        has_bom: false,
        eol,
    })
}

pub fn encode_text(
    text: &str,
    encoding_label: &str,
    has_bom: bool,
    eol: &str,
) -> AppResult<Vec<u8>> {
    let enc = encoding_from_label(encoding_label).ok_or_else(|| {
        AppError::new(
            "UNSUPPORTED_ENCODING",
            format!("不支持的目标编码: {encoding_label}"),
        )
    })?;
    let with_eol = apply_eol(text, eol);

    let mut out = Vec::with_capacity(with_eol.len() + 3);
    if enc == UTF_8 {
        if has_bom {
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
        }
        out.extend_from_slice(with_eol.as_bytes());
        return Ok(out);
    }

    if enc == UTF_16LE {
        if has_bom {
            out.extend_from_slice(&[0xFF, 0xFE]);
        }
        for u in with_eol.encode_utf16() {
            out.extend_from_slice(&u.to_le_bytes());
        }
        return Ok(out);
    }

    if enc == UTF_16BE {
        if has_bom {
            out.extend_from_slice(&[0xFE, 0xFF]);
        }
        for u in with_eol.encode_utf16() {
            out.extend_from_slice(&u.to_be_bytes());
        }
        return Ok(out);
    }

    let (encoded, _, had_unmappable) = enc.encode(&with_eol);
    if had_unmappable {
        return Err(AppError::encoding_loss(format!(
            "内容包含无法用 {} 编码表示的字符，是否转换为 UTF-8 保存？",
            encoding_label
        )));
    }
    out.extend_from_slice(&encoded);
    Ok(out)
}

fn strip_bom_for_encoding<'a>(bytes: &'a [u8], enc: &'static Encoding) -> (&'a [u8], bool) {
    if enc == UTF_8 && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        (&bytes[3..], true)
    } else if (enc == UTF_16LE && bytes.starts_with(&[0xFF, 0xFE]))
        || (enc == UTF_16BE && bytes.starts_with(&[0xFE, 0xFF]))
    {
        (&bytes[2..], true)
    } else {
        (bytes, false)
    }
}

fn is_valid_utf8_prefix(slice: &[u8]) -> bool {
    match std::str::from_utf8(slice) {
        Ok(_) => true,
        Err(e) => e.error_len().is_none(), // truncated multi-byte char at slice boundary is ok
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_utf8_crlf_and_bom() {
        let orig = "hello\r\n世界\r\n";
        let bytes = encode_text(orig, "UTF-8", true, "CRLF").unwrap();
        assert!(bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
        let decoded = decode_bytes(&bytes, None).unwrap();
        assert_eq!(decoded.encoding, "UTF-8");
        assert!(decoded.has_bom);
        assert_eq!(decoded.eol, "CRLF");
        assert_eq!(decoded.text, "hello\n世界\n");
    }

    #[test]
    fn roundtrip_gbk_chinese() {
        let orig = "中文配置文件测试\nkey=值";
        let bytes = encode_text(orig, "GBK", false, "LF").unwrap();
        assert!(std::str::from_utf8(&bytes).is_err());
        let decoded = decode_bytes(&bytes, None).unwrap();
        assert_eq!(decoded.encoding, "GBK");
        assert_eq!(decoded.text, orig);
    }

    #[test]
    fn roundtrip_utf16le() {
        let orig = "line1\n中文";
        let bytes = encode_text(orig, "UTF-16LE", true, "CRLF").unwrap();
        let decoded = decode_bytes(&bytes, None).unwrap();
        assert_eq!(decoded.encoding, "UTF-16LE");
        assert!(decoded.has_bom);
        assert_eq!(decoded.eol, "CRLF");
        assert_eq!(decoded.text, orig);
    }
}
