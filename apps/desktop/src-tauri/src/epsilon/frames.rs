//! Epsilon の解析エンジンと標準入出力でやり取りする「枠」の符号化（F26）。
//!
//! 1 つの枠は `[頭の長さ u32 BE][頭: UTF-8 の JSON][本文の長さ u32 BE][本文のバイト列]`。本文が無い枠は、本文の長さが 0。
//! 本体からエンジンへの要求も、エンジンから本体への答え・知らせも、同じ形。頭の長さは 16 MiB、本文の長さは 32 MiB が上限
//! （エンジンの決まり。それを超える長さを告げる枠は、中身を読む前に壊れた枠として断る）。
//! 読む側は、ちょうど枠の境目で終わったときだけ「終わり」（`None`）とし、途中で切れたものは壊れた枠として扱う。

use std::fmt;
use std::io::{self, Read, Write};

use serde_json::Value;

/// 頭の JSON の上限（バイト）。
pub const HEADER_LIMIT: usize = 16 * 1024 * 1024;
/// 本文の上限（バイト）。
pub const BODY_LIMIT: usize = 32 * 1024 * 1024;

/// 読んだ枠 1 つ。
#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    /// 頭（JSON のオブジェクト）。
    pub header: Value,
    /// 本文（無ければ空）。
    pub body: Vec<u8>,
}

/// 枠を読み書きできなかった理由。
#[derive(Debug)]
pub enum FrameError {
    /// 読み書きの失敗。
    Io(io::Error),
    /// 枠の途中で終わった（どの部分で切れたか）。
    Truncated(&'static str),
    /// 頭が上限（16 MiB）を超える長さを告げた・書こうとした。
    HeaderTooLarge(usize),
    /// 本文が上限（32 MiB）を超える長さを告げた・書こうとした。
    BodyTooLarge(usize),
    /// 頭が、UTF-8 の JSON のオブジェクトではない。
    BadHeader(String),
}

impl fmt::Display for FrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FrameError::Io(e) => write!(f, "エンジンとの通信を読み書きできませんでした（{e}）"),
            FrameError::Truncated(part) => {
                write!(f, "エンジンからの枠が途中で切れました（{part}）")
            }
            FrameError::HeaderTooLarge(size) => {
                write!(f, "エンジンからの枠の頭が大きすぎます（{size} バイト）")
            }
            FrameError::BodyTooLarge(size) => {
                write!(f, "エンジンからの枠の本文が大きすぎます（{size} バイト）")
            }
            FrameError::BadHeader(reason) => {
                write!(f, "エンジンからの枠の頭を読めません（{reason}）")
            }
        }
    }
}

impl std::error::Error for FrameError {}

impl From<io::Error> for FrameError {
    fn from(e: io::Error) -> Self {
        FrameError::Io(e)
    }
}

/// 枠 1 つ分のバイト列にする。上限を超える頭・本文は、書かずに断る。
pub fn encode_frame(header: &Value, body: &[u8]) -> Result<Vec<u8>, FrameError> {
    let head = serde_json::to_vec(header).map_err(|e| FrameError::BadHeader(e.to_string()))?;
    if head.len() > HEADER_LIMIT {
        return Err(FrameError::HeaderTooLarge(head.len()));
    }
    if body.len() > BODY_LIMIT {
        return Err(FrameError::BodyTooLarge(body.len()));
    }
    let mut out = Vec::with_capacity(8 + head.len() + body.len());
    out.extend_from_slice(&(head.len() as u32).to_be_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(body);
    Ok(out)
}

/// 枠を 1 つ書いて、流す。
pub fn write_frame<W: Write>(
    writer: &mut W,
    header: &Value,
    body: &[u8],
) -> Result<(), FrameError> {
    let bytes = encode_frame(header, body)?;
    writer.write_all(&bytes)?;
    writer.flush()?;
    Ok(())
}

/// ちょうど `buf.len()` バイトを読む。最初の 1 バイトの前に終わったら `Ok(false)`、途中で終わったら `Truncated`。
fn read_full<R: Read>(
    reader: &mut R,
    buf: &mut [u8],
    part: &'static str,
) -> Result<bool, FrameError> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) => {
                return if filled == 0 {
                    Ok(false)
                } else {
                    Err(FrameError::Truncated(part))
                };
            }
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(true)
}

/// 長さのとおりのバイト列を読む。告げられた長さの分を一度に確保せず、読めた分だけ増やす（嘘の長さで、メモリを使い果たさない）。
fn read_bytes<R: Read>(
    reader: &mut R,
    length: usize,
    part: &'static str,
) -> Result<Vec<u8>, FrameError> {
    let mut out = Vec::new();
    let got = reader
        .by_ref()
        .take(length as u64)
        .read_to_end(&mut out)
        .map_err(FrameError::Io)?;
    if got < length {
        return Err(FrameError::Truncated(part));
    }
    Ok(out)
}

/// 枠を 1 つ読む。枠の境目でちょうど終わっていたら `Ok(None)`。長さが上限を超える・途中で切れる・頭が JSON のオブジェクトでないときは、断る。
pub fn read_frame<R: Read>(reader: &mut R) -> Result<Option<Frame>, FrameError> {
    let mut length = [0u8; 4];
    if !read_full(reader, &mut length, "頭の長さ")? {
        return Ok(None);
    }
    let header_len = u32::from_be_bytes(length) as usize;
    if header_len > HEADER_LIMIT {
        return Err(FrameError::HeaderTooLarge(header_len));
    }
    let head = read_bytes(reader, header_len, "頭")?;
    if !read_full(reader, &mut length, "本文の長さ")? {
        return Err(FrameError::Truncated("本文の長さ"));
    }
    let body_len = u32::from_be_bytes(length) as usize;
    if body_len > BODY_LIMIT {
        return Err(FrameError::BodyTooLarge(body_len));
    }
    let body = read_bytes(reader, body_len, "本文")?;
    let text = std::str::from_utf8(&head).map_err(|e| FrameError::BadHeader(e.to_string()))?;
    let header: Value =
        serde_json::from_str(text).map_err(|e| FrameError::BadHeader(e.to_string()))?;
    if !header.is_object() {
        return Err(FrameError::BadHeader(
            "JSON のオブジェクトではありません".to_string(),
        ));
    }
    Ok(Some(Frame { header, body }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    /// 1 回に決まった数のバイトずつしか返さない読み手（枠が、読みの途中で切れて届く場合）。
    struct Chunked<'a> {
        data: &'a [u8],
        sizes: Vec<usize>,
        next: usize,
    }

    impl Read for Chunked<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.data.is_empty() {
                return Ok(0);
            }
            let size = self.sizes[self.next % self.sizes.len()];
            self.next += 1;
            let n = size.min(buf.len()).min(self.data.len());
            buf[..n].copy_from_slice(&self.data[..n]);
            self.data = &self.data[n..];
            Ok(n)
        }
    }

    #[test]
    fn a_frame_round_trips_with_and_without_a_body() {
        let header =
            json!({"id": 7, "command": "result", "request": {"resultId": "x"}, "日本語": "牌"});
        for body in [
            Vec::new(),
            vec![0u8, 1, 2, 255, 0x1f, 0x8b],
            vec![9u8; 100_000],
        ] {
            let bytes = encode_frame(&header, &body).unwrap();
            let frame = read_frame(&mut Cursor::new(bytes.clone()))
                .unwrap()
                .unwrap();
            assert_eq!(frame.header, header);
            assert_eq!(frame.body, body);
            // 長さの欄は、4 バイトの大きい順
            let head_len = u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize;
            assert_eq!(head_len, serde_json::to_vec(&header).unwrap().len());
            let at = 4 + head_len;
            assert_eq!(
                u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize,
                body.len()
            );
            assert_eq!(bytes.len(), at + 4 + body.len());
        }
    }

    #[test]
    fn write_frame_writes_the_same_bytes_as_encode_frame() {
        let header = json!({"id": 1, "command": "models", "request": {}});
        let mut out = Vec::new();
        write_frame(&mut out, &header, b"abc").unwrap();
        assert_eq!(out, encode_frame(&header, b"abc").unwrap());
    }

    #[test]
    fn frames_that_arrive_in_small_chunks_are_read_whole_and_in_order() {
        let first = json!({"id": 1, "ok": true, "response": {"a": "あ"}});
        let second = json!({"id": 2, "ok": true});
        let mut bytes = encode_frame(&first, b"").unwrap();
        bytes.extend(encode_frame(&second, &[7u8; 1000]).unwrap());
        for sizes in [vec![1], vec![2, 3], vec![5, 1, 7], vec![4], vec![3, 1000]] {
            let mut reader = Chunked {
                data: &bytes,
                sizes: sizes.clone(),
                next: 0,
            };
            let a = read_frame(&mut reader).unwrap().unwrap();
            let b = read_frame(&mut reader).unwrap().unwrap();
            assert_eq!(a.header, first, "{sizes:?}");
            assert!(a.body.is_empty());
            assert_eq!(b.header, second);
            assert_eq!(b.body, vec![7u8; 1000]);
            // 境目でちょうど終わると、終わり
            assert!(read_frame(&mut reader).unwrap().is_none());
        }
    }

    #[test]
    fn an_empty_stream_is_the_end_and_a_stream_cut_in_the_middle_is_broken() {
        assert!(read_frame(&mut Cursor::new(Vec::<u8>::new()))
            .unwrap()
            .is_none());
        let bytes = encode_frame(&json!({"id": 3}), b"body-bytes").unwrap();
        // どこで切っても、壊れた枠（最初の 0 バイトだけが、終わり）
        for cut in 1..bytes.len() {
            let error = read_frame(&mut Cursor::new(bytes[..cut].to_vec())).unwrap_err();
            assert!(
                matches!(error, FrameError::Truncated(_)),
                "{cut}: {error:?}"
            );
        }
    }

    #[test]
    fn a_length_over_the_limit_is_refused_before_anything_is_read_or_allocated() {
        let mut huge_header = Vec::new();
        huge_header.extend_from_slice(&((HEADER_LIMIT as u32) + 1).to_be_bytes());
        let error = read_frame(&mut Cursor::new(huge_header)).unwrap_err();
        assert!(matches!(error, FrameError::HeaderTooLarge(n) if n == HEADER_LIMIT + 1));

        let mut huge_body = encode_frame(&json!({"id": 1}), b"").unwrap();
        let at = huge_body.len() - 4;
        huge_body[at..].copy_from_slice(&((BODY_LIMIT as u32) + 1).to_be_bytes());
        let error = read_frame(&mut Cursor::new(huge_body)).unwrap_err();
        assert!(matches!(error, FrameError::BodyTooLarge(n) if n == BODY_LIMIT + 1));

        // 長さだけ大きく告げて、中身が無い枠は、確保せずに途中で切れたと分かる
        let mut lying = Vec::new();
        lying.extend_from_slice(&(HEADER_LIMIT as u32).to_be_bytes());
        lying.extend_from_slice(b"{}");
        let error = read_frame(&mut Cursor::new(lying)).unwrap_err();
        assert!(matches!(error, FrameError::Truncated("頭")), "{error:?}");

        // 書く側も、上限を超えるものは書かない
        let big_header = json!({"x": "a".repeat(HEADER_LIMIT)});
        assert!(matches!(
            encode_frame(&big_header, b"").unwrap_err(),
            FrameError::HeaderTooLarge(_)
        ));
        assert!(matches!(
            encode_frame(&json!({}), &vec![0u8; BODY_LIMIT + 1]).unwrap_err(),
            FrameError::BodyTooLarge(_)
        ));
    }

    #[test]
    fn a_header_that_is_not_a_utf8_json_object_is_refused() {
        let frame = |head: &[u8]| {
            let mut bytes = Vec::new();
            bytes.extend_from_slice(&(head.len() as u32).to_be_bytes());
            bytes.extend_from_slice(head);
            bytes.extend_from_slice(&0u32.to_be_bytes());
            read_frame(&mut Cursor::new(bytes))
        };
        for bad in [
            &b""[..],
            b"not json",
            b"[1,2]",
            b"\"text\"",
            b"123",
            b"null",
            &[0xff, 0xfe, 0xfd],
            b"{\"id\":",
        ] {
            let error = frame(bad).unwrap_err();
            assert!(
                matches!(error, FrameError::BadHeader(_)),
                "{bad:?}: {error:?}"
            );
        }
        assert!(frame(b"{}").unwrap().is_some());
    }

    #[test]
    fn the_messages_are_japanese() {
        for error in [
            FrameError::Truncated("頭"),
            FrameError::HeaderTooLarge(1),
            FrameError::BodyTooLarge(1),
            FrameError::BadHeader("x".to_string()),
            FrameError::Io(io::Error::other("x")),
        ] {
            assert!(error.to_string().contains("エンジン"), "{error}");
        }
    }
}
