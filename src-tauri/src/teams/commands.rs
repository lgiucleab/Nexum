//! Tauri side of agent teams: the commands the window calls, and the
//! watcher that turns each team agent's finished turn into a hand-over.
//! `team://changed` tells the window to reload a project's teams.

use super::service::{self, NewTeam, TeamError};
use super::{Role, Team};
use crate::commands::{ApiError, AppState};
use crate::events::AgentEvent;
use crate::relay::client::remote_sink;
use crate::sessions::service::ServiceError;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::broadcast::error::RecvError;
use uuid::Uuid;

impl From<TeamError> for ApiError {
    fn from(e: TeamError) -> Self {
        match e {
            TeamError::Invalid => ApiError::new("teams.invalid", e.to_string()),
            TeamError::Service(e) => e.into(),
        }
    }
}

/// Tells the window a project's teams changed.
fn changed(app: &AppHandle) {
    let _ = app.emit("team://changed", ());
}

/// A project's active teams, with agents and pending hand-overs.
#[tauri::command]
pub fn teams_list(state: State<'_, AppState>, project_id: Uuid) -> Result<Vec<Team>, ApiError> {
    Ok(super::list(&state.ready()?.db, project_id)?)
}

/// Creates a team (its worktree and three sessions). Nothing is sent yet.
#[tauri::command]
pub async fn team_create(
    app: AppHandle,
    state: State<'_, AppState>,
    new: NewTeam,
) -> Result<Team, ApiError> {
    let r = state.ready()?;
    let sink = |sid: Uuid| remote_sink(app.clone(), sid);
    let team = service::create(&r.sessions, &r.db, &r.data_dir, sink, new).await?;
    changed(&app);
    Ok(team)
}

/// Turns a team's automatic mode on or off.
#[tauri::command]
pub fn team_set_auto(
    app: AppHandle,
    state: State<'_, AppState>,
    team_id: Uuid,
    auto: bool,
) -> Result<(), ApiError> {
    if !super::set_auto(&state.ready()?.db, team_id, auto)? {
        return Err(ServiceError::NotFound(team_id).into());
    }
    changed(&app);
    Ok(())
}

/// Sends a pending hand-over, optionally to another agent or with edited text.
#[tauri::command]
pub async fn team_send_handover(
    app: AppHandle,
    state: State<'_, AppState>,
    id: Uuid,
    to: Option<Role>,
    text: Option<String>,
) -> Result<(), ApiError> {
    let r = state.ready()?;
    let sink = |sid: Uuid| remote_sink(app.clone(), sid);
    let result = service::send(&r.sessions, &r.db, &sink, id, to, text).await;
    changed(&app);
    Ok(result?)
}

/// Drops a pending hand-over without sending it.
#[tauri::command]
pub fn team_dismiss_handover(
    app: AppHandle,
    state: State<'_, AppState>,
    id: Uuid,
) -> Result<(), ApiError> {
    super::delete_handover(&state.ready()?.db, id)?;
    changed(&app);
    Ok(())
}

/// Watches every session's events for the life of the app; a team agent's
/// finished turn becomes a hand-over.
pub fn start_watcher(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let Ok(r) = &state.0 else { return };
        let mut feed = r.sessions.subscribe();
        loop {
            let (id, is_error) = match feed.recv().await {
                Ok((id, AgentEvent::TurnEnd { is_error, .. })) => (id, is_error),
                Ok(_) | Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return,
            };
            let sink = |sid: Uuid| remote_sink(app.clone(), sid);
            if let Ok(true) = service::on_turn_end(&r.sessions, &r.db, sink, id, is_error).await {
                changed(&app);
            }
        }
    });
}
