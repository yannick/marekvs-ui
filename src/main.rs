//! marekvs-ui: one binary that watches a marekvs cluster and serves the UI.

mod admin;
mod cluster;
mod config;
mod explorer;
mod fleet;
mod metrics;
mod resp;
mod slot;
mod trie;
mod web;

pub mod pb {
    tonic::include_proto!("marekvs.ui.v1");
}

use axum::routing::get;
use tower::Layer;
use tower_http::compression::CompressionLayer;

#[tokio::main]
async fn main() {
    if std::env::args().any(|a| a == "--help" || a == "-h") {
        print!("{}", config::HELP);
        return;
    }
    if std::env::args().any(|a| a == "--version" || a == "-V") {
        println!("marekvs-ui {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let cfg = match config::Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("marekvs-ui: {e}\n\n{}", config::HELP);
            std::process::exit(2);
        }
    };
    let listen = cfg.listen;
    tracing::info!(
        seeds = ?cfg.seeds,
        %listen,
        admin = cfg.admin_token.is_some(),
        "marekvs-ui {} starting",
        env!("CARGO_PKG_VERSION")
    );

    let cluster = cluster::Cluster::new(cfg);
    let fleet = fleet::Fleet::new(cluster.clone());
    tokio::spawn(fleet.clone().run());
    let explorer = explorer::Explorer::new(cluster.clone());

    let web_layer = tonic_web::GrpcWebLayer::new();
    let grpc = tonic::service::Routes::new(
        web_layer.layer(pb::fleet_server::FleetServer::new(fleet::FleetSvc(fleet))),
    )
    .add_service(web_layer.layer(pb::explorer_server::ExplorerServer::new(
        explorer::ExplorerSvc(explorer),
    )))
    .add_service(
        web_layer.layer(pb::admin_server::AdminServer::new(admin::AdminSvc(
            cluster.clone(),
        ))),
    )
    .into_axum_router();

    // The page and its assets are compressed; the streams are not, since a
    // compressor would hold their messages back.
    let site = axum::Router::new()
        .fallback(web::serve)
        .layer(CompressionLayer::new());
    let app = grpc
        .route("/healthz", get(|| async { "ok\n" }))
        .fallback_service(site);

    let listener = match tokio::net::TcpListener::bind(listen).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("marekvs-ui: cannot listen on {listen}: {e}");
            std::process::exit(1);
        }
    };
    tracing::info!("serving on http://{listen}");
    let shutdown = async {
        let ctrl_c = tokio::signal::ctrl_c();
        #[cfg(unix)]
        {
            let mut term =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                    .expect("signal handler");
            tokio::select! { _ = ctrl_c => {}, _ = term.recv() => {} }
        }
        #[cfg(not(unix))]
        let _ = ctrl_c.await;
        tracing::info!("shutting down");
    };
    if let Err(e) = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown)
        .await
    {
        eprintln!("marekvs-ui: {e}");
        std::process::exit(1);
    }
}
