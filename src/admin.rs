//! Edits, the console and draining, behind the admin token.

use std::time::Instant;

use std::sync::Arc;
use tonic::{Request, Response, Status};

use crate::cluster::Cluster;
use crate::explorer::node_for;
use crate::pb;
use crate::resp::{error_text, is_reply, to_pb};

pub struct AdminSvc(pub Arc<Cluster>);

/// Constant-time comparison, so the token cannot be guessed byte by byte.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

impl AdminSvc {
    fn authorize<T>(&self, req: &Request<T>) -> Result<(), Status> {
        let Some(token) = &self.0.cfg.admin_token else {
            return Err(Status::permission_denied(
                "editing is off: start marekvs-ui with MAREKVS_UI_ADMIN_TOKEN",
            ));
        };
        let presented = req
            .metadata()
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .unwrap_or("");
        if same(presented.trim().as_bytes(), token.as_bytes()) {
            Ok(())
        } else {
            Err(Status::unauthenticated("wrong or missing admin token"))
        }
    }
}

/// Commands that would take the UI's own connections away or block them.
const REFUSED: &[&str] = &[
    "SUBSCRIBE",
    "PSUBSCRIBE",
    "SSUBSCRIBE",
    "MONITOR",
    "QUIT",
    "RESET",
    "SELECT",
    "AUTH",
    "HELLO",
    "CLIENT",
    "BLPOP",
    "BRPOP",
    "BLMOVE",
    "BRPOPLPUSH",
    "BZPOPMIN",
    "BZPOPMAX",
    "BLMPOP",
    "BZMPOP",
    "XREAD",
    "XREADGROUP",
    "WAIT",
    "MULTI",
    "EXEC",
    "DISCARD",
    "WATCH",
    "SHUTDOWN",
];

#[tonic::async_trait]
impl pb::admin_server::Admin for AdminSvc {
    async fn exec(
        &self,
        req: Request<pb::ExecRequest>,
    ) -> Result<Response<pb::ExecResponse>, Status> {
        self.authorize(&req)?;
        let req = req.into_inner();
        let Some(name) = req.args.first() else {
            return Err(Status::invalid_argument("no command"));
        };
        let upper = String::from_utf8_lossy(name).to_ascii_uppercase();
        if REFUSED.contains(&upper.as_str()) {
            return Err(Status::invalid_argument(format!(
                "{upper} is not available here: it would block or take over the shared connection"
            )));
        }
        let (node, addr) = match req.node {
            Some(id) => self.0.node_conn(id).await.map(|(a, _)| (id, a)),
            None => node_for(&self.0, req.args.get(1).map(Vec::as_slice)).await,
        }
        .map_err(Status::unavailable)?;
        let mut cmd = redis::cmd(&upper);
        for a in &req.args[1..] {
            cmd.arg(a.as_slice());
        }
        let began = Instant::now();
        let reply = match self.0.query(&addr, &cmd).await {
            Ok(v) => to_pb(&v),
            Err(e) if is_reply(&e) => pb::RespValue {
                kind: Some(pb::resp_value::Kind::Error(error_text(&e))),
            },
            Err(e) => return Err(Status::unavailable(format!("{addr}: {e}"))),
        };
        tracing::info!(node, command = %upper, "admin exec");
        Ok(Response::new(pb::ExecResponse {
            reply: Some(reply),
            took_ms: began.elapsed().as_secs_f64() * 1000.0,
            node,
        }))
    }

    async fn drain(
        &self,
        req: Request<pb::DrainRequest>,
    ) -> Result<Response<pb::DrainResponse>, Status> {
        self.authorize(&req)?;
        let req = req.into_inner();
        let topo = self.0.topology();
        let addr = topo
            .node(req.node)
            .and_then(|n| n.metrics_addr(&self.0.cfg))
            .ok_or_else(|| Status::not_found(format!("node {} is not known", req.node)))?;
        let what = if req.undrain { "undrain" } else { "drain" };
        let mut post = self.0.http.post(format!("http://{addr}/{what}"));
        if let Some(t) = &self.0.cfg.node_admin_token {
            post = post.bearer_auth(t);
        }
        let resp = post
            .send()
            .await
            .map_err(|e| Status::unavailable(format!("{addr}: {e}")))?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        tracing::warn!(node = req.node, %what, %status, "admin drain");
        if status.is_success() {
            Ok(Response::new(pb::DrainResponse {
                message: body.trim().to_string(),
            }))
        } else if status == http::StatusCode::UNAUTHORIZED {
            Err(Status::permission_denied(
                "marekvs refused: set MAREKVS_UI_NODE_ADMIN_TOKEN to its MAREKVS_ADMIN_TOKEN",
            ))
        } else {
            Err(Status::unavailable(format!(
                "{addr}: HTTP {status}: {}",
                body.trim()
            )))
        }
    }
}
