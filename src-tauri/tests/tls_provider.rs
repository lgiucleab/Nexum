//! The app must be able to open TLS connections: with two rustls crypto
//! backends compiled in, rustls only works once one is chosen.

/// A TLS client config can be built after the app's start-up step.
#[test]
fn tls_client_config_builds_after_startup() {
    nexum_lib::install_tls_provider();
    let roots = rustls::RootCertStore::empty();
    let _ = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
}
