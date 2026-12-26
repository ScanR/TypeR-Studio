use anyhow::{Result, ensure};
use std::time::Duration;
use ureq::{
    Agent,
    tls::{RootCerts, TlsConfig, TlsProvider},
};

pub fn agent(https: bool, timeout: Option<Duration>) -> Agent {
    Agent::config_builder()
        .user_agent(concat!("TypeR-Studio/", env!("CARGO_PKG_VERSION")))
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .timeout_per_read(Some(Duration::from_secs(90)))
        .https_only(https)
        .timeout_connect(Some(Duration::from_secs(12)))
        .timeout_global(timeout)
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .build()
        .into()
}
pub fn download(agent: &Agent, url: &str, limit: usize) -> Result<Vec<u8>> {
    let mut reply = agent.get(url).header("Cache-Control", "no-cache").call()?;
    ensure!(reply.status().is_success(), "HTTP {}", reply.status());
    Ok(reply
        .body_mut()
        .with_config()
        .limit(limit as u64)
        .read_to_vec()?)
}
