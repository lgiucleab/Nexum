//! What teams do: create a team (one worktree, three sessions), turn an
//! agent's finished turn into a hand-over (sent at once in automatic mode),
//! and send or dismiss hand-overs. Tauri-free: callers pass the event sink
//! the receiving agent's chat streams to.

use super::{HandOver, Role, Team, TeamAgent};
use crate::adapters::ClientKind;
use crate::sessions::service::{EventSink, ServiceError, SessionService};
use crate::sessions::{self, NewSession, Session, SessionStatus, messages};
use crate::storage::{Db, now_ms};
use crate::{accounts, git, projects};
use serde::Deserialize;
use std::path::Path;
use uuid::Uuid;

/// Most review rounds automatic mode may be set to.
pub const MAX_ROUNDS: u32 = 10;

/// One agent the owner picked in New team.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewAgent {
    pub role: Role,
    pub account_id: Uuid,
    pub client: ClientKind,
    pub permission_mode: Option<String>,
}

/// What New team submits.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewTeam {
    pub project_id: Uuid,
    pub name: String,
    pub agents: Vec<NewAgent>,
    pub auto: bool,
    pub max_rounds: u32,
    /// CLI effort value for all three agents (`None`: the CLI's default).
    #[serde(default)]
    pub effort: Option<String>,
    /// A chat whose conversation briefs the Planner as its first message.
    #[serde(default)]
    pub brief_from: Option<Uuid>,
}

/// Why a team can't be created as asked.
#[derive(Debug, thiserror::Error)]
pub enum TeamError {
    #[error(
        "a team needs one agent per role, an account of the agent's CLI, a name and 1–10 rounds"
    )]
    Invalid,
    #[error(transparent)]
    Service(#[from] ServiceError),
}

impl From<crate::storage::StorageError> for TeamError {
    fn from(e: crate::storage::StorageError) -> Self {
        TeamError::Service(e.into())
    }
}

/// What happens to a finished turn's hand-over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// Sent at once (automatic mode, rounds left).
    Send,
    /// Kept as a card for the owner.
    Card,
}

/// Whether `from`'s hand-over goes out on its own. A round is one Builder →
/// Reviewer hand-over: once the team has had `max_rounds` reviews, the
/// Builder's and the Reviewer's hand-overs wait for the owner.
pub fn decide(team: &Team, from: Role, turn_error: bool) -> Decision {
    let rounds_left = team.reviews < team.max_rounds;
    if team.auto && !turn_error && (from == Role::Planner || rounds_left) {
        Decision::Send
    } else {
        Decision::Card
    }
}

/// Creates a team: the Planner's session gets a new worktree, the Builder's
/// and the Reviewer's share it. Everything is checked first; if a later
/// step fails, what was made is removed again. With `brief_from`, the
/// Planner is sent that chat's conversation (its events go to `sink`); a
/// brief that fails once the team exists is logged, not returned.
pub async fn create(
    svc: &SessionService,
    db: &Db,
    data_dir: &Path,
    sink: impl Fn(Uuid) -> EventSink,
    new: NewTeam,
) -> Result<Team, TeamError> {
    let name = new.name.trim().to_string();
    let valid = !name.is_empty()
        && (1..=MAX_ROUNDS).contains(&new.max_rounds)
        && new.agents.len() == Role::ALL.len()
        && Role::ALL
            .iter()
            .all(|r| new.agents.iter().filter(|a| a.role == *r).count() == 1);
    if !valid {
        return Err(TeamError::Invalid);
    }
    for a in &new.agents {
        match accounts::get(db, a.account_id)? {
            Some(acc) if acc.client == a.client => {}
            _ => return Err(TeamError::Invalid),
        }
    }
    projects::get(db, new.project_id)?
        .and_then(|p| p.path)
        .ok_or(TeamError::Invalid)?;

    let agent = |r: Role| {
        new.agents
            .iter()
            .find(|a| a.role == r)
            .expect("checked above")
    };
    let request = |r: Role| {
        let a = agent(r);
        NewSession {
            project_id: new.project_id,
            account_id: a.account_id,
            client: a.client,
            title: format!("{name} · {}", title(r)),
            model: None,
            worktree_path: None,
            branch: None,
            effort: new.effort.clone(),
            permission_mode: a.permission_mode.clone(),
            use_worktree: false,
            parent_session_id: None,
        }
    };
    let planner = svc
        .create(
            NewSession {
                use_worktree: true,
                ..request(Role::Planner)
            },
            data_dir,
        )
        .await?;
    let mut made = vec![planner.clone()];
    let result: Result<Team, TeamError> = (|| {
        for r in [Role::Builder, Role::Reviewer] {
            made.push(sessions::create(
                db,
                NewSession {
                    worktree_path: planner.worktree_path.clone(),
                    branch: planner.branch.clone(),
                    ..request(r)
                },
            )?);
        }
        let team = Team {
            id: Uuid::now_v7(),
            project_id: new.project_id,
            name: name.clone(),
            auto: new.auto,
            max_rounds: new.max_rounds,
            reviews: 0,
            created_at: now_ms(),
            agents: Role::ALL
                .iter()
                .zip(&made)
                .map(|(r, s)| TeamAgent {
                    role: *r,
                    session_id: s.id,
                })
                .collect(),
            handovers: vec![],
        };
        super::insert(db, &team)?;
        Ok(team)
    })();
    if result.is_err() {
        // Best effort: the worktree goes first (it checks the sessions are idle, and they are new).
        let _ = svc.delete_worktree(planner.id).await;
        for s in &made {
            let _ = sessions::delete(db, s.id);
        }
    }
    let team = result?;
    // The team exists from here on: a brief that can't be read or sent is
    // logged, never returned, or a retry would make a second team. The
    // Planner then waits idle for the owner. (ServiceError names session
    // ids, so the send failure is logged without it.)
    if let Some(chat) = new.brief_from {
        match super::transcript_brief(db, chat, super::MAX_BRIEF_CHARS) {
            Ok(brief) => {
                if svc
                    .send(planner.id, &brief, sink(planner.id))
                    .await
                    .is_err()
                {
                    eprintln!("team created, but its Planner could not be sent the chat brief");
                }
            }
            Err(e) => eprintln!("team created, but the chat brief could not be read: {e}"),
        }
    }
    Ok(team)
}

/// The English role name used in session titles.
fn title(r: Role) -> &'static str {
    match r {
        Role::Planner => "Planner",
        Role::Builder => "Builder",
        Role::Reviewer => "Reviewer",
    }
}

/// An agent's turn ended: stores its hand-over to the next role, and sends
/// it at once when automatic mode allows. Returns whether the team changed.
/// A turn with nothing to pass on (no text, and no changes for a Builder)
/// makes no hand-over.
pub async fn on_turn_end(
    svc: &SessionService,
    db: &Db,
    sink: impl Fn(Uuid) -> EventSink,
    session_id: Uuid,
    turn_error: bool,
) -> Result<bool, ServiceError> {
    let Some((team, from)) = super::of_session(db, session_id)? else {
        return Ok(false);
    };
    // Queued messages each end a turn; hand over once they are all answered.
    let session = sessions::get(db, session_id)?.ok_or(ServiceError::NotFound(session_id))?;
    if session.status != SessionStatus::Idle {
        return Ok(false);
    }
    let text = messages::turn_reply(db, session_id)?.trim().to_string();
    // The Builder's changes are worth handing over even without a reply.
    if text.is_empty() && (from != Role::Builder || changes(svc, &session).await?.is_empty()) {
        return Ok(false);
    }
    let h = HandOver {
        id: Uuid::now_v7(),
        from,
        to: from.next(),
        text,
        with_diff: from == Role::Builder,
        created_at: now_ms(),
    };
    super::put_handover(db, team.id, &h)?;
    if decide(&team, from, turn_error) == Decision::Send {
        // A failed send leaves the card for the owner.
        let _ = send(svc, db, &sink, h.id, None, None).await;
    }
    Ok(true)
}

/// Sends a pending hand-over to `to` (default: the template's next role)
/// with `text` (default: the stored one). A Builder's hand-over gets the
/// worktree's changes appended. The card is dropped once the send is
/// accepted; a refused send keeps it.
pub async fn send(
    svc: &SessionService,
    db: &Db,
    sink: &impl Fn(Uuid) -> EventSink,
    id: Uuid,
    to: Option<Role>,
    text: Option<String>,
) -> Result<(), ServiceError> {
    let (team, h) = super::handover(db, id)?.ok_or(ServiceError::NotFound(id))?;
    let to = to.unwrap_or(h.to);
    let target = team
        .agent(to)
        .filter(|_| to != h.from)
        .ok_or(ServiceError::NotFound(id))?;
    // Claimed before any await, so a double click or an automatic send can't send it twice.
    if !super::delete_handover(db, id)? {
        return Err(ServiceError::NotFound(id));
    }
    let sent = async {
        let mut body = text.clone().unwrap_or_else(|| h.text.clone());
        if h.with_diff {
            let sender = team.agent(h.from).ok_or(ServiceError::NotFound(id))?;
            let session = sessions::get(db, sender)?.ok_or(ServiceError::NotFound(sender))?;
            let diff = changes(svc, &session).await?;
            if !diff.is_empty() {
                body = format!("{body}\n\nThe changes:\n```diff\n{diff}\n```");
            }
        }
        svc.send_from(target, body.trim(), Some(h.from), sink(target))
            .await
    }
    .await;
    if let Err(e) = sent {
        // A refused send keeps the card.
        super::restore_handover(db, team.id, &h)?;
        return Err(e);
    }
    if to == Role::Reviewer {
        super::count_review(db, team.id)?;
    }
    Ok(())
}

/// The uncommitted changes in a session's folder, trimmed; empty when there are none.
async fn changes(svc: &SessionService, session: &Session) -> Result<String, ServiceError> {
    let diff = git::diff_for_message(&svc.work_dir(session)?).await?;
    Ok(diff.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn team(auto: bool, reviews: u32) -> Team {
        Team {
            id: Uuid::now_v7(),
            project_id: Uuid::now_v7(),
            name: "t".into(),
            auto,
            max_rounds: 2,
            reviews,
            created_at: 0,
            agents: vec![],
            handovers: vec![],
        }
    }

    #[test]
    fn automatic_mode_stops_at_the_round_limit() {
        use Decision::*;
        use Role::*;
        // Manual: always a card.
        for r in Role::ALL {
            assert_eq!(decide(&team(false, 0), r, false), Card);
        }
        // Automatic with rounds left: everything goes.
        for r in Role::ALL {
            assert_eq!(decide(&team(true, 1), r, false), Send);
        }
        // Limit reached: the review loop waits; a failed turn always waits.
        assert_eq!(decide(&team(true, 2), Builder, false), Card);
        assert_eq!(decide(&team(true, 2), Reviewer, false), Card);
        assert_eq!(decide(&team(true, 0), Planner, true), Card);
    }
}
