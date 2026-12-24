//! The one integration-test binary of this crate.
//!
//! Every test starts the real router on `127.0.0.1:0` with settings fixed in code, so nothing
//! depends on the environment and nothing touches a real staff API or a real key.
//!
//! - `protocol`: rmcp's own client in its three lifecycles (needs `--features spike`).
//! - `http_edges`: plain HTTP requests written from the protocol description, not through the SDK.
//!   rmcp talking to rmcp shares one model of the protocol and would hide a wrong field or header.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

mod harness;
mod http_edges;
#[cfg(feature = "spike")]
mod protocol;
