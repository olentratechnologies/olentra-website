//! What this server's own hop costs.
//!
//! 2,000 times in a row, on connections that are already open: the stand-in staff API is asked
//! `whoami` directly, and then the `whoami` tool is called through `/mcp`, which asks the
//! stand-in the same thing. The difference between the two is what this server adds: reading the
//! HTTP request, the gate, the MCP layer, the tool, shaping, and writing the reply. No database
//! and no real staff API is involved, so the numbers say nothing about them.
//!
//! There are two runs. With two worker threads, as the server has in production, the difference
//! also holds the hand-overs between threads, which on a laptop are most of it. On one thread
//! there are none, and what is left is the work itself; that run also prints what the server's
//! own log line says about each call.
//!
//! Ignored unless asked for:
//!
//! ```text
//! cargo test --locked --release -- --ignored --nocapture --test-threads=1 the_hop
//! ```
//!
//! (`--test-threads=1` keeps the two runs from getting in each other's way. Without `--release`
//! it measures an unoptimised build, which is several times slower.)

use std::time::{Duration, Instant};

use serde_json::json;

use crate::harness::{TestServer, capture_logs, http_client, log_field};

const WARM_UP: usize = 200;
const PAIRS: usize = 2_000;

/// The value below which `percent` of the sorted samples lie.
fn percentile(sorted: &[Duration], percent: usize) -> Duration {
    let rank = (sorted.len() * percent).div_ceil(100).max(1);
    sorted[rank - 1]
}

fn summary(name: &str, mut samples: Vec<Duration>) -> Duration {
    samples.sort_unstable();
    let [median, ninetieth, ninety_ninth] =
        [50, 90, 99].map(|percent| percentile(&samples, percent));
    println!(
        "  {name:<36} median {:>7.1} µs   90th {:>7.1} µs   99th {:>7.1} µs",
        median.as_secs_f64() * 1e6,
        ninetieth.as_secs_f64() * 1e6,
        ninety_ninth.as_secs_f64() * 1e6,
    );
    median
}

/// Runs the pairs and prints the three lines. Returns the median of the difference.
async fn measure(setting: &str) -> Duration {
    let server = TestServer::start_with(|config| {
        // The budgets are not what is measured.
        config.requests_per_minute = 10_000_000;
        config.calls_per_minute = 10_000_000;
    })
    .await;

    let direct_client = http_client();
    let mcp_client = http_client();
    let whoami_url = format!("{}/staff/v1/whoami", server.staff.base_url);
    let call = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": "whoami", "arguments": {} }
    })
    .to_string();

    let direct = || async {
        let started = Instant::now();
        let response = direct_client
            .get(&whoami_url)
            .header("Authorization", server.bearer())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        let body = response.bytes().await.unwrap();
        let took = started.elapsed();
        assert!(body.len() > 500);
        took
    };
    let through_mcp = || async {
        let started = Instant::now();
        let response = server
            .post(&mcp_client)
            .body(call.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        let body = response.bytes().await.unwrap();
        let took = started.elapsed();
        assert!(body.len() > 300);
        took
    };

    for _ in 0..WARM_UP {
        direct().await;
        through_mcp().await;
    }
    server.staff.forget();

    let (mut direct_times, mut mcp_times, mut extra) = (
        Vec::with_capacity(PAIRS),
        Vec::with_capacity(PAIRS),
        Vec::with_capacity(PAIRS),
    );
    let started = Instant::now();
    for _ in 0..PAIRS {
        let alone = direct().await;
        let through = through_mcp().await;
        direct_times.push(alone);
        mcp_times.push(through);
        // A pair where the direct call happened to be the slower one counts as no extra cost.
        extra.push(through.saturating_sub(alone));
    }
    let whole = started.elapsed();

    // Each pair asked the stand-in twice: once directly, once through the tool.
    assert_eq!(server.staff.seen().len(), 2 * PAIRS);

    let profile = if cfg!(debug_assertions) {
        "debug"
    } else {
        "release"
    };
    println!();
    println!(
        "{PAIRS} paired calls on warm connections, {setting}, {profile} build, {:.1} s in all",
        whole.as_secs_f64()
    );
    summary("stand-in staff API, asked directly", direct_times);
    summary("whoami tool through /mcp", mcp_times);
    summary("difference (this server's hop)", extra)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "a benchmark; see the top of tests/it/bench.rs for the command"]
async fn the_hop_through_this_server_with_two_worker_threads() {
    let median_extra = measure("two worker threads").await;
    println!();
    // Not a performance requirement, only a guard against something being badly wrong.
    assert!(median_extra < Duration::from_millis(50), "{median_extra:?}");
}

#[tokio::test]
#[ignore = "a benchmark; see the top of tests/it/bench.rs for the command"]
async fn the_hop_through_this_server_on_one_thread() {
    let (logs, _guard) = capture_logs();
    let median_extra = measure("one thread").await;

    // What the server itself measured, from its log line for each of the calls above.
    let lines = logs.tool_calls();
    let measured = &lines[lines.len() - PAIRS..];
    let micros = |field: &str| -> Vec<Duration> {
        measured
            .iter()
            .map(|line| Duration::from_micros(log_field(line, field).parse().unwrap()))
            .collect()
    };
    let (total, upstream, shaping) = (
        micros("total_us"),
        micros("upstream_us"),
        micros("shape_us"),
    );
    let own: Vec<Duration> = total
        .iter()
        .zip(&upstream)
        .map(|(total, upstream)| total.saturating_sub(*upstream))
        .collect();
    println!("  from the server's own log line of each call:");
    summary("total_us (inside the tool call)", total);
    summary("upstream_us (waiting for the reply)", upstream);
    summary("total_us minus upstream_us", own);
    summary("shape_us (part of the line above)", shaping);
    println!();

    assert!(median_extra < Duration::from_millis(50), "{median_extra:?}");
}
