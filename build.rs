//! Compiles the API with protox (no protoc needed) and makes sure the embedded
//! frontend directory exists, so `cargo build` works before `npm run build`.

fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo:rerun-if-changed=proto");
    let fds = protox::compile(["marekvs/ui/v1/ui.proto"], ["proto"])?;
    tonic_prost_build::configure()
        .build_client(false)
        .compile_fds(fds)?;

    let dist = std::path::Path::new("web/dist");
    if !dist.join("index.html").exists() {
        std::fs::create_dir_all(dist)?;
        std::fs::write(
            dist.join("index.html"),
            "<!doctype html><meta charset=utf-8><title>marekvs-ui</title>\
             <p style=\"font-family:monospace\">The frontend was not built: run \
             <code>just web</code> (or <code>npm --prefix web run build</code>) and rebuild.</p>",
        )?;
    }
    println!("cargo:rerun-if-changed=web/dist");
    Ok(())
}
