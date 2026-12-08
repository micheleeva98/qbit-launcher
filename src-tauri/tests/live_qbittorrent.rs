//! Live test against a real qBittorrent. Ignored by default. Run with:
//!   QBT_URL=http://localhost:8080 QBT_USER=admin QBT_PASS=... cargo test --test live_qbittorrent -- --ignored --nocapture
//! It adds Big Buck Bunny (CC-BY, Blender Foundation) in the stopped state.

#[path = "../src/qbit.rs"]
#[allow(dead_code)]
mod qbit;

use qbit::{AddOptions, QbitClient};

#[tokio::test]
#[ignore]
async fn live_roundtrip() {
    let url = std::env::var("QBT_URL").unwrap_or_else(|_| "http://localhost:8080".into());
    let user = std::env::var("QBT_USER").unwrap_or_default();
    let pass = std::env::var("QBT_PASS").unwrap_or_default();

    let mut c = QbitClient::new(&url).unwrap();
    let version = c.login(&user, &pass).await.expect("login");
    println!("qBittorrent {version}");

    let plugins = c.search_plugins().await.expect("plugins");
    println!("{} plugins, {} enabled", plugins.len(), plugins.iter().filter(|p| p.enabled).count());

    if plugins.iter().any(|p| p.enabled) {
        let id = c.search_start("ubuntu", "enabled", "all").await.expect("start");
        for _ in 0..30 {
            let r = c.search_results(id, 0, 5).await.expect("results");
            println!("status={} total={}", r.status, r.total);
            if r.status == "Stopped" {
                for x in r.results {
                    println!("  {} | {} B | S{} | {:?}", x.file_name, x.file_size, x.nb_seeders, x.engine_name);
                }
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        c.search_stop(id).await.unwrap();
        c.search_delete(id).await.unwrap();
    }

    let magnet = "magnet:?xt=urn:btih:dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c&dn=Big+Buck+Bunny";
    c.add_url(magnet, &AddOptions { stopped: Some(true), ..Default::default() }).await.expect("add");
    println!("added Big Buck Bunny (stopped)");
}
