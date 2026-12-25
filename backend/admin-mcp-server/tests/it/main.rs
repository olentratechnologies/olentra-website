//! The one integration-test binary of this crate.
//!
//! Every test starts the real router on `127.0.0.1:0` with settings fixed in code, so nothing
//! depends on the environment and nothing touches a real staff API or a real key.
//!
//! - `protocol`: rmcp's own client in its three lifecycles (needs `--features spike`).
//! - `http_edges`: plain HTTP requests written from the protocol description, not through the SDK.
//!   rmcp talking to rmcp shares one model of the protocol and would hide a wrong field or header.
//! - `staff_api`: the client for the staff API, against the stand-in in `harness`.
//! - `shaping`: lenient reading, text cutting, the byte budget, the scrub and the tripwire, as
//!   they show in what a tool answers.
//! - `limits`: the two budgets per key, and the rule about cached answers.
//! - `whoami`, `applications`, `applicants`, `interns` and every module named after a file in
//!   `src/tools`: the tools of that file.
//! - `bench`: the cost of this server's own hop. Ignored unless asked for.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

mod applicants;
mod applications;
mod assignments;
mod attendance;
mod bench;
mod certificates;
mod emails;
mod followups;
mod harness;
mod http_edges;
mod intern_work;
mod interns;
mod limits;
mod needing_work;
mod offers;
mod overview;
mod portal;
mod projects;
#[cfg(feature = "spike")]
mod protocol;
mod setup;
mod shaping;
mod staff_api;
mod standing;
mod tasks;
mod teams;
mod whoami;
