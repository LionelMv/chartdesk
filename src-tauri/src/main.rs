// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Arc;

fn main() {
    // `chartdesk --dump SYMBOL TF COUNT [SESSION]` prints bars as JSON (used for browser testing).
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--dump") {
        let st = Arc::new(chartdesk_lib::AppState::default());
        let (Some(sym), Some(tf)) = (args.get(2), args.get(3)) else {
            eprintln!("usage: chartdesk --dump SYMBOL TF [COUNT] [server|ny18:ZONE]");
            std::process::exit(2);
        };
        let count: usize = args.get(4).and_then(|s| s.parse().ok()).unwrap_or(5000);
        let s = st.series(sym).expect("load");
        let session = chartdesk_lib::data::Session::parse(args.get(5).map(String::as_str));
        let f = st.frame_session(sym, tf, &session).expect("frame");
        let w = chartdesk_lib::data::window(&f, "latest", None, count);
        println!(
            "{}",
            serde_json::json!({ "digits": s.digits, "base_sec": s.base_sec, "bars": w })
        );
        return;
    }
    chartdesk_lib::run()
}
