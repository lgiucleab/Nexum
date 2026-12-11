//! Agent teams: a Planner, a Builder and a Reviewer working on one task in a
//! shared worktree. Nexum carries their hand-overs: when an agent's turn ends
//! it stores a pending hand-over to the next role, which the owner sends,
//! edits, redirects or dismisses (or which goes out at once in automatic
//! mode, up to a number of review rounds). Teams are not synced.

pub mod commands;
pub mod service;

use crate::storage::{Db, StorageError, uuid_from};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// A role in the built-in template.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Planner,
    Builder,
    Reviewer,
}

impl Role {
    /// Every role, in the template's order.
    pub const ALL: [Role; 3] = [Role::Planner, Role::Builder, Role::Reviewer];

    /// Who this role hands its work to.
    pub fn next(self) -> Role {
        match self {
            Role::Planner | Role::Reviewer => Role::Builder,
            Role::Builder => Role::Reviewer,
        }
    }

    /// What Nexum puts before the agent's first message to its CLI.
    pub fn brief(self) -> &'static str {
        match self {
            Role::Planner => {
                "You are the Planner of a team. Read the code and write a step-by-step plan for the task: files to change and tests to add. Do not edit files."
            }
            Role::Builder => {
                "You are the Builder of a team. Carry out the plan you are given, with tests, and run them. Say briefly what you changed."
            }
            Role::Reviewer => {
                "You are the Reviewer of a team. Review the changes you are given. List concrete problems with file and line, or say it is ready. Do not edit files."
            }
        }
    }

    /// The stored name.
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Planner => "planner",
            Role::Builder => "builder",
            Role::Reviewer => "reviewer",
        }
    }

    /// Parses a stored name.
    pub fn parse(s: &str) -> Option<Role> {
        Role::ALL.into_iter().find(|r| r.as_str() == s)
    }
}

/// One agent of a team: a session playing a role.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamAgent {
    pub role: Role,
    pub session_id: Uuid,
}

/// Work waiting to go from one agent to the next.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandOver {
    pub id: Uuid,
    pub from: Role,
    pub to: Role,
    /// The sender's reply, as it will be sent (the owner may edit it).
    pub text: String,
    /// Whether the worktree's diff is added when it is sent (Builder's hand-overs).
    pub with_diff: bool,
    pub created_at: i64,
}

/// A team and its state.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    pub id: Uuid,
    pub project_id: Uuid,
    pub name: String,
    /// Hand-overs go out without a card while `reviews < max_rounds`.
    pub auto: bool,
    pub max_rounds: u32,
    /// Builder → Reviewer hand-overs sent so far.
    pub reviews: u32,
    pub created_at: i64,
    pub agents: Vec<TeamAgent>,
    /// Pending hand-overs, at most one per sender.
    pub handovers: Vec<HandOver>,
}

impl Team {
    /// The session playing `role`.
    pub fn agent(&self, role: Role) -> Option<Uuid> {
        self.agents
            .iter()
            .find(|a| a.role == role)
            .map(|a| a.session_id)
    }
}

/// Reads a stored role, failing the row on an unknown name.
fn role_from(s: &str) -> rusqlite::Result<Role> {
    Role::parse(s)
        .ok_or_else(|| rusqlite::Error::InvalidColumnType(0, s.into(), rusqlite::types::Type::Text))
}

/// Stores a new team and its agents.
pub fn insert(db: &Db, team: &Team) -> Result<(), StorageError> {
    db.with(|c| {
        let tx = c.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO teams (id, project_id, name, auto, max_rounds, reviews, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![team.id.to_string(), team.project_id.to_string(), team.name, team.auto, team.max_rounds, team.reviews, team.created_at],
        )?;
        for a in &team.agents {
            tx.execute(
                "INSERT INTO team_agents (team_id, session_id, role) VALUES (?1, ?2, ?3)",
                params![team.id.to_string(), a.session_id.to_string(), a.role.as_str()],
            )?;
        }
        tx.commit()
    })
}

/// Loads the teams `filter` selects (a WHERE clause on `teams`), with agents and hand-overs.
fn load(db: &Db, filter: &str, arg: String) -> Result<Vec<Team>, StorageError> {
    db.with(|c| {
        let mut st = c.prepare(&format!(
            "SELECT id, project_id, name, auto, max_rounds, reviews, created_at FROM teams WHERE {filter} ORDER BY created_at, id"
        ))?;
        let mut teams = st
            .query_map([arg], |r| {
                Ok(Team {
                    id: uuid_from(&r.get::<_, String>(0)?)?,
                    project_id: uuid_from(&r.get::<_, String>(1)?)?,
                    name: r.get(2)?,
                    auto: r.get(3)?,
                    max_rounds: r.get(4)?,
                    reviews: r.get(5)?,
                    created_at: r.get(6)?,
                    agents: vec![],
                    handovers: vec![],
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut agents = c.prepare("SELECT role, session_id FROM team_agents WHERE team_id = ?1")?;
        let mut hands = c.prepare(
            "SELECT id, from_role, to_role, text, with_diff, created_at FROM team_handovers WHERE team_id = ?1 ORDER BY created_at, id",
        )?;
        for t in &mut teams {
            t.agents = agents
                .query_map([t.id.to_string()], |r| {
                    Ok(TeamAgent { role: role_from(&r.get::<_, String>(0)?)?, session_id: uuid_from(&r.get::<_, String>(1)?)? })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            // Template order, whatever order the rows come in.
            t.agents.sort_by_key(|a| Role::ALL.iter().position(|r| *r == a.role));
            t.handovers = hands
                .query_map([t.id.to_string()], |r| {
                    Ok(HandOver {
                        id: uuid_from(&r.get::<_, String>(0)?)?,
                        from: role_from(&r.get::<_, String>(1)?)?,
                        to: role_from(&r.get::<_, String>(2)?)?,
                        text: r.get(3)?,
                        with_diff: r.get(4)?,
                        created_at: r.get(5)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
        }
        Ok(teams)
    })
}

/// The teams of a project, oldest first, with agents and pending hand-overs.
pub fn list(db: &Db, project_id: Uuid) -> Result<Vec<Team>, StorageError> {
    load(db, "project_id = ?1", project_id.to_string())
}

/// The team a session belongs to, and its role there.
pub fn of_session(db: &Db, session_id: Uuid) -> Result<Option<(Team, Role)>, StorageError> {
    let team = load(
        db,
        "id = (SELECT team_id FROM team_agents WHERE session_id = ?1)",
        session_id.to_string(),
    )?
    .pop();
    Ok(team.and_then(|t| {
        let role = t.agents.iter().find(|a| a.session_id == session_id)?.role;
        Some((t, role))
    }))
}

/// Stores a pending hand-over, replacing the sender's earlier one.
pub fn put_handover(db: &Db, team_id: Uuid, h: &HandOver) -> Result<(), StorageError> {
    insert_handover(db, team_id, h, "REPLACE")
}

/// Puts back a hand-over whose send failed, unless its sender has a newer one by now.
pub fn restore_handover(db: &Db, team_id: Uuid, h: &HandOver) -> Result<(), StorageError> {
    insert_handover(db, team_id, h, "IGNORE")
}

/// Inserts a hand-over; `conflict` says what happens when its sender already has one.
fn insert_handover(
    db: &Db,
    team_id: Uuid,
    h: &HandOver,
    conflict: &str,
) -> Result<(), StorageError> {
    db.with(|c| {
        c.execute(
            &format!("INSERT OR {conflict} INTO team_handovers (id, team_id, from_role, to_role, text, with_diff, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)"),
            params![h.id.to_string(), team_id.to_string(), h.from.as_str(), h.to.as_str(), h.text, h.with_diff, h.created_at],
        )
        .map(|_| ())
    })
}

/// A pending hand-over and its team.
pub fn handover(db: &Db, id: Uuid) -> Result<Option<(Team, HandOver)>, StorageError> {
    let team = load(
        db,
        "id = (SELECT team_id FROM team_handovers WHERE id = ?1)",
        id.to_string(),
    )?
    .pop();
    Ok(team.and_then(|t| {
        let h = t.handovers.iter().find(|h| h.id == id)?.clone();
        Some((t, h))
    }))
}

/// Drops a pending hand-over (sent or dismissed); false when it was already gone.
pub fn delete_handover(db: &Db, id: Uuid) -> Result<bool, StorageError> {
    db.with(|c| {
        c.execute("DELETE FROM team_handovers WHERE id = ?1", [id.to_string()])
            .map(|n| n > 0)
    })
}

/// Turns automatic mode on or off; false when there is no such team.
pub fn set_auto(db: &Db, team_id: Uuid, auto: bool) -> Result<bool, StorageError> {
    db.with(|c| {
        c.execute(
            "UPDATE teams SET auto = ?2 WHERE id = ?1",
            params![team_id.to_string(), auto],
        )
        .map(|n| n > 0)
    })
}

/// Most characters a transcript brief may have.
pub const MAX_BRIEF_CHARS: usize = 20_000;

/// A chat's conversation as plain text, for briefing a team's Planner. The
/// oldest messages are dropped first so the result fits `max_chars`.
pub fn transcript_brief(
    db: &Db,
    session_id: Uuid,
    max_chars: usize,
) -> Result<String, StorageError> {
    use crate::events::AgentEvent;
    let head = "Conversation so far, from another chat:\n\n";
    // The CLI's reply arrives as many deltas: one assistant message is a run of them.
    let mut parts: Vec<(&str, String)> = Vec::new();
    for m in crate::sessions::messages::list(db, session_id)? {
        match m.event {
            AgentEvent::UserMessage { text, .. } => parts.push(("User", text)),
            AgentEvent::TextDelta { text } => match parts.last_mut() {
                Some(("Assistant", t)) => t.push_str(&text),
                _ => parts.push(("Assistant", text)),
            },
            _ => {}
        }
    }
    let mut budget = max_chars.saturating_sub(head.chars().count());
    let mut kept = Vec::new();
    for (who, t) in parts.iter().rev() {
        let line = format!("{who}: {}", t.trim());
        // Separator counts too; the newest message is cut rather than dropped.
        let need = line.chars().count() + if kept.is_empty() { 0 } else { 2 };
        if need > budget {
            if kept.is_empty() {
                let tail: Vec<char> = line.chars().rev().take(budget).collect();
                kept.push(tail.into_iter().rev().collect::<String>());
            }
            break;
        }
        budget -= need;
        kept.push(line);
    }
    kept.reverse();
    Ok(format!("{head}{}", kept.join("\n\n")))
}

/// Counts one more review round.
pub fn count_review(db: &Db, team_id: Uuid) -> Result<(), StorageError> {
    db.with(|c| {
        c.execute(
            "UPDATE teams SET reviews = reviews + 1 WHERE id = ?1",
            [team_id.to_string()],
        )
        .map(|_| ())
    })
}

/// Deletes a team (its sessions stay, as plain sessions).
pub fn delete(db: &Db, team_id: Uuid) -> Result<(), StorageError> {
    db.with(|c| {
        c.execute("DELETE FROM teams WHERE id = ?1", [team_id.to_string()])
            .map(|_| ())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::fixture::session;
    use crate::storage::{now_ms, test_db};

    /// A team of three fixture sessions in one project.
    fn team(db: &Db) -> Team {
        let s: Vec<_> = (0..3).map(|_| session(db)).collect();
        Team {
            id: Uuid::now_v7(),
            project_id: s[0].project_id,
            name: "Voice input".into(),
            auto: true,
            max_rounds: 3,
            reviews: 0,
            created_at: now_ms(),
            agents: Role::ALL
                .iter()
                .zip(&s)
                .map(|(r, s)| TeamAgent {
                    role: *r,
                    session_id: s.id,
                })
                .collect(),
            handovers: vec![],
        }
    }

    fn hand(from: Role, text: &str) -> HandOver {
        HandOver {
            id: Uuid::now_v7(),
            from,
            to: from.next(),
            text: text.into(),
            with_diff: from == Role::Builder,
            created_at: now_ms(),
        }
    }

    #[test]
    fn routing_follows_the_template() {
        assert_eq!(Role::Planner.next(), Role::Builder);
        assert_eq!(Role::Builder.next(), Role::Reviewer);
        assert_eq!(Role::Reviewer.next(), Role::Builder);
        for r in Role::ALL {
            assert_eq!(Role::parse(r.as_str()), Some(r));
            assert!(!r.brief().is_empty());
        }
    }

    #[test]
    fn a_team_round_trips_with_its_agents() {
        let (_d, db) = test_db();
        let t = team(&db);
        insert(&db, &t).unwrap();
        assert_eq!(list(&db, t.project_id).unwrap(), vec![t.clone()]);
        let builder = t.agent(Role::Builder).unwrap();
        let (found, role) = of_session(&db, builder).unwrap().unwrap();
        assert_eq!((found.id, role), (t.id, Role::Builder));
        assert!(of_session(&db, Uuid::now_v7()).unwrap().is_none());
    }

    #[test]
    fn a_newer_handover_replaces_the_senders_earlier_one() {
        let (_d, db) = test_db();
        let t = team(&db);
        insert(&db, &t).unwrap();
        put_handover(&db, t.id, &hand(Role::Builder, "first")).unwrap();
        let second = hand(Role::Builder, "second");
        put_handover(&db, t.id, &second).unwrap();
        put_handover(&db, t.id, &hand(Role::Planner, "plan")).unwrap();
        let got = list(&db, t.project_id).unwrap().remove(0).handovers;
        assert_eq!(got.len(), 2);
        let (team_of, h) = handover(&db, second.id).unwrap().unwrap();
        assert_eq!((team_of.id, h.text.as_str()), (t.id, "second"));
        delete_handover(&db, second.id).unwrap();
        assert!(handover(&db, second.id).unwrap().is_none());
        count_review(&db, t.id).unwrap();
        assert_eq!(list(&db, t.project_id).unwrap()[0].reviews, 1);
        delete(&db, t.id).unwrap();
        assert!(list(&db, t.project_id).unwrap().is_empty());
        assert!(of_session(&db, builder_of(&t)).unwrap().is_none());
    }

    fn builder_of(t: &Team) -> Uuid {
        t.agent(Role::Builder).unwrap()
    }
}
