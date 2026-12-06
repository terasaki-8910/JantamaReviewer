//! Epsilon の解析（F26）を動かすときの失敗の理由。画面に出せる日本語の文を持つ。

use std::fmt;

/// 解析の失敗。`is_fatal` が真のものは、エンジンのプロセスがもう使えない（まとめて動かしている残りの半荘も、そこで止める）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EpsilonError {
    /// Epsilon AI Reviewer の解析エンジンが見つからない・使えない（理由つき）。
    Unavailable(String),
    /// この半荘が見つからない・結果（`report.json`）がまだ無い。
    NoReport(String),
    /// 結果（`report.json`）の牌譜（`mjai_log`）を読めない。
    BadReport(String),
    /// エンジンを起動できなかった。
    Start(String),
    /// エンジンとのやり取りが壊れた（枠が読めない・予想外の答え）。
    Protocol(String),
    /// エンジンが起動に失敗したと知らせた・途中で終わった。
    Engine(String),
    /// エンジンが、この要求を断った（半荘ごとの失敗。エンジンはそのまま使える）。
    Rejected { code: String, message: String },
    /// 半荘 1 つあたりの時間（5 分）を超えたので、エンジンを止めた。
    Timeout,
    /// 取り消された。
    Cancelled,
    /// エンジンが返した結果の文書が、使える形ではない・頼んだモデルのものではない。
    BadResult(String),
    /// ファイルを読み書きできなかった。
    Io(String),
}

impl EpsilonError {
    /// エンジンのプロセスが、もう使えないか。
    pub fn is_fatal(&self) -> bool {
        matches!(
            self,
            EpsilonError::Unavailable(_)
                | EpsilonError::Start(_)
                | EpsilonError::Protocol(_)
                | EpsilonError::Engine(_)
                | EpsilonError::Timeout
                | EpsilonError::Cancelled
        )
    }
}

impl fmt::Display for EpsilonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            EpsilonError::Unavailable(reason) => f.write_str(reason),
            EpsilonError::NoReport(id) => {
                write!(f, "半荘 {id} は、まだ結果を取り込んでいません")
            }
            EpsilonError::BadReport(reason) => {
                write!(f, "この半荘の牌譜を Epsilon に渡せません（{reason}）")
            }
            EpsilonError::Start(reason) => {
                write!(f, "Epsilon の解析エンジンを起動できませんでした: {reason}")
            }
            EpsilonError::Protocol(reason) => {
                write!(
                    f,
                    "Epsilon の解析エンジンとのやり取りが壊れました（{reason}）"
                )
            }
            EpsilonError::Engine(reason) => {
                write!(f, "Epsilon の解析エンジンが止まりました（{reason}）")
            }
            EpsilonError::Rejected { code, message } => {
                write!(f, "Epsilon の解析エンジンが断りました（{code}: {message}）")
            }
            EpsilonError::Timeout => {
                f.write_str("Epsilon の解析が 5 分たっても終わらなかったので、エンジンを止めました")
            }
            EpsilonError::Cancelled => f.write_str("解析を取り消しました"),
            EpsilonError::BadResult(reason) => {
                write!(f, "Epsilon が返した結果を使えません（{reason}）")
            }
            EpsilonError::Io(reason) => {
                write!(
                    f,
                    "Epsilon の結果のファイルを読み書きできませんでした: {reason}"
                )
            }
        }
    }
}

impl std::error::Error for EpsilonError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_message_is_japanese_and_only_process_level_failures_are_fatal() {
        let all = [
            (EpsilonError::Unavailable("x".into()), true),
            (EpsilonError::NoReport("x".into()), false),
            (EpsilonError::BadReport("x".into()), false),
            (EpsilonError::Start("x".into()), true),
            (EpsilonError::Protocol("x".into()), true),
            (EpsilonError::Engine("x".into()), true),
            (
                EpsilonError::Rejected {
                    code: "c".into(),
                    message: "m".into(),
                },
                false,
            ),
            (EpsilonError::Timeout, true),
            (EpsilonError::Cancelled, true),
            (EpsilonError::BadResult("x".into()), false),
            (EpsilonError::Io("x".into()), false),
        ];
        for (error, fatal) in all {
            assert_eq!(error.is_fatal(), fatal, "{error:?}");
            let text = error.to_string();
            assert!(
                !matches!(error, EpsilonError::Unavailable(_)) || text == "x",
                "{text}"
            );
            if !matches!(error, EpsilonError::Unavailable(_)) {
                assert!(
                    text.chars().any(|c| ('\u{3040}'..='\u{30FF}').contains(&c)
                        || ('\u{4E00}'..='\u{9FFF}').contains(&c)),
                    "{text}"
                );
            }
        }
        assert!(EpsilonError::Timeout.to_string().contains("5 分"));
    }
}
