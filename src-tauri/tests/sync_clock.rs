//! Clock skew: a server clock more than 5 minutes ahead warns once and makes
//! new stamps follow server time; once the clocks agree again (say, NTP fixed
//! this one) the offset is cleared, and a server behind never moves stamps
//! backwards. Its own test binary, because the offset
//! is process-wide and other tests' pushes would reset it.

mod sync_support;

use nexum_lib::projects;
use nexum_lib::sync::engine::{SinkEvent, Warning};
use nexum_lib::sync::fake_server::FakeServer;
use sync_support::*;
use uuid::Uuid;

/// `updated_at` of project `id` on `dev`.
fn stamp(dev: &Dev, id: Uuid) -> i64 {
    dev.db
        .with(|c| {
            c.query_row(
                "SELECT updated_at FROM projects WHERE id = ?1",
                [id.to_string()],
                |r| r.get(0),
            )
        })
        .unwrap()
}

#[tokio::test]
async fn skewed_clock_warns_and_uses_server_time() {
    let server = FakeServer::new();
    let ahead = 10 * 60 * 1000;
    server.set_clock_offset(ahead);
    let (a, _b, _) = pair(&server, "u").await;
    projects::add(&a.db, &tmp_path("first")).unwrap();
    a.engine.push_once().await.unwrap();
    let warnings = a
        .events()
        .into_iter()
        .filter(|e| *e == SinkEvent::Warning(Warning::ClockSkew))
        .count();
    assert_eq!(warnings, 1);

    // Stamps written after the warning follow the server clock.
    let p = projects::add(&a.db, &tmp_path("second")).unwrap();
    let local = chrono::Utc::now().timestamp_millis();
    assert!(stamp(&a, p.id) >= local + ahead - 60_000);

    // The clocks agree again: the offset goes away (it is not a ratchet).
    server.set_clock_offset(0);
    a.engine.push_once().await.unwrap();
    let q = projects::add(&a.db, &tmp_path("third")).unwrap();
    let local = chrono::Utc::now().timestamp_millis();
    assert!((stamp(&a, q.id) - local).abs() < 60_000);
    // Still one warning per process.
    let warnings = a
        .events()
        .into_iter()
        .filter(|e| *e == SinkEvent::Warning(Warning::ClockSkew))
        .count();
    assert_eq!(warnings, 1);

    // A server far behind never moves this device's stamps backwards. (One
    // test, not two: the offset is process-wide, and parallel tests would
    // race on it.)
    server.set_clock_offset(-3 * 60 * 60 * 1000);
    a.engine.push_once().await.unwrap();
    let r = projects::add(&a.db, &tmp_path("fourth")).unwrap();
    assert!(stamp(&a, r.id) >= chrono::Utc::now().timestamp_millis() - 60_000);
}
