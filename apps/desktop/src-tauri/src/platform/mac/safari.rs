//! この Mac の Safari の版を読む（mjai の窓の User-Agent に使うだけ）。

use objc2_foundation::{NSBundle, NSString};

/// mjai の窓の User-Agent: この Mac の Safari の版を名乗る（`mjai_nav::safari_user_agent`）。読めなければ WKWebView の既定のまま。
pub fn mjai_user_agent() -> Option<String> {
    let bundle = NSBundle::bundleWithPath(&NSString::from_str("/Applications/Safari.app"))?;
    let version =
        bundle.objectForInfoDictionaryKey(&NSString::from_str("CFBundleShortVersionString"))?;
    let version = version.downcast::<NSString>().ok()?;
    crate::import::mjai_nav::safari_user_agent(&version.to_string())
}
