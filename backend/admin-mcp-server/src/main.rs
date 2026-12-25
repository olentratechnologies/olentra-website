//! Reads the environment, sets up logging and serves until SIGINT or SIGTERM.

use std::{net::SocketAddr, process::ExitCode, time::Duration};

use olentra_admin_mcp::{Config, build_app, serve};
use tokio::net::TcpListener;
use tracing::Level;
use tracing_subscriber::{filter::Targets, layer::SubscriberExt, util::SubscriberInitExt};

/// After a stop signal, how much longer than one request timeout to wait for requests in flight.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);

// Two worker threads: the work is waiting on the staff API, and fewer threads means less memory.
#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> ExitCode {
    init_logging();
    log_panics_without_their_message();

    let config = match Config::from_env() {
        Ok(config) => config,
        Err(error) => {
            tracing::error!(%error, "cannot start: a setting is not usable");
            return ExitCode::from(2);
        }
    };
    let address = SocketAddr::new(config.host, config.port);
    let listener = match TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(error) => {
            tracing::error!(%address, %error, "cannot start: the address could not be bound");
            return ExitCode::FAILURE;
        }
    };
    let give_up_after = config.request_timeout.saturating_add(SHUTDOWN_GRACE);
    let (staff_api, requests_per_minute, calls_per_minute) = (
        config.staff_api_url.clone(),
        config.requests_per_minute,
        config.calls_per_minute,
    );
    let app = match build_app(config) {
        Ok(app) => app,
        Err(problem) => {
            tracing::error!(problem, "cannot start");
            return ExitCode::FAILURE;
        }
    };
    tracing::info!(
        %address,
        %staff_api,
        requests_per_minute,
        calls_per_minute,
        version = env!("CARGO_PKG_VERSION"),
        "olentra-admin-mcp is listening"
    );
    let (stopping, stopped) = tokio::sync::oneshot::channel::<()>();
    let serving = serve(listener, app, async move {
        stop_signal().await;
        tracing::info!("stop signal received: finishing the requests in flight");
        let _ = stopping.send(());
    });
    // A connection that never finishes its request must not keep the process alive for ever.
    let out_of_patience = async move {
        let _ = stopped.await;
        tokio::time::sleep(give_up_after).await;
    };

    tokio::select! {
        result = serving => match result {
            Ok(()) => {
                tracing::info!("stopped");
                ExitCode::SUCCESS
            }
            Err(error) => {
                tracing::error!(%error, "the server stopped with an error");
                ExitCode::FAILURE
            }
        },
        () = out_of_patience => {
            tracing::warn!("requests in flight did not finish in time: stopping anyway");
            ExitCode::SUCCESS
        }
    }
}

/// Own code at info, rmcp at warn.
///
/// At info rmcp writes three lines for every request. At trace it writes whole requests and
/// replies, which here contain names and email addresses: never turn that on against real data.
fn init_logging() {
    let levels = Targets::new()
        .with_default(Level::INFO)
        .with_target("rmcp", Level::WARN);
    let started = tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer().with_writer(std::io::stderr))
        .with(levels)
        .try_init();
    if let Err(error) = started {
        eprintln!("logging could not be set up: {error}");
    }
}

/// Logs where a panic happened and nothing else. The default hook prints the panic message, and
/// that message can quote the data being handled (a failed text cut prints the text).
fn log_panics_without_their_message() {
    std::panic::set_hook(Box::new(|info| match info.location() {
        Some(location) => tracing::error!(
            file = location.file(),
            line = location.line(),
            column = location.column(),
            "panic"
        ),
        None => tracing::error!("panic at an unknown location"),
    }));
}

/// Completes on SIGINT (Ctrl+C) or SIGTERM.
async fn stop_signal() {
    let interrupt = async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            tracing::error!(%error, "cannot listen for Ctrl+C");
            std::future::pending::<()>().await;
        }
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(error) => {
                tracing::error!(%error, "cannot listen for SIGTERM");
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = interrupt => {}
        () = terminate => {}
    }
}
