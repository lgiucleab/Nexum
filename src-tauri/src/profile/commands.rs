//! Tauri commands for the profile: name, email and picture.

use serde::Serialize;
use tauri::State;

use super::{Names, ProfileError, clear_photo, current_photo, names, set_names, set_photo};
use crate::commands::{ApiError, AppState};

impl From<ProfileError> for ApiError {
    fn from(e: ProfileError) -> Self {
        Self::new(e.code(), e)
    }
}

/// What the profile shows.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    /// The full name: the user's own, else the sign-in one.
    pub name: Option<String>,
    /// The short name shown at the bottom of the sidebar, when set.
    pub alias: Option<String>,
    pub email: Option<String>,
    /// The picture as a data URL.
    pub photo: Option<String>,
    /// `"own"`, `"sync"` or `"none"`: where `photo` comes from.
    pub source: &'static str,
    /// Signed in, but the stored sign-in predates profile data: sign in again to get it.
    pub needs_sign_in_again: bool,
}

/// The profile: own picture first, then the sign-in one.
#[tauri::command]
pub async fn profile_get(state: State<'_, AppState>) -> Result<Profile, ApiError> {
    let ready = state.ready()?;
    let id = match &ready.sync {
        Some(p) => p.auth.identity().await?,
        None => None,
    };
    let photo = current_photo(&ready.data_dir);
    let own = names(&ready.data_dir);
    Ok(Profile {
        name: own
            .full_name
            .or_else(|| id.as_ref().and_then(|i| i.name.clone())),
        alias: own.alias,
        email: id.as_ref().and_then(|i| i.email.clone()),
        source: match &photo {
            Some((_, true)) => "own",
            Some(_) => "sync",
            None => "none",
        },
        photo: photo.map(|p| p.0),
        needs_sign_in_again: id.is_some_and(|i| !i.profile_known),
    })
}

/// Stores the user's own picture; the bytes are the raw request body (a PNG).
#[tauri::command]
pub async fn profile_set_photo(
    request: tauri::ipc::Request<'_>,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(ProfileError::InvalidPhoto.into());
    };
    Ok(set_photo(&state.ready()?.data_dir, bytes)?)
}

/// Removes the user's own picture.
#[tauri::command]
pub async fn profile_clear_photo(state: State<'_, AppState>) -> Result<(), ApiError> {
    Ok(clear_photo(&state.ready()?.data_dir)?)
}

/// Stores the user's own full name and alias (blank clears one).
#[tauri::command]
pub async fn profile_set_names(names: Names, state: State<'_, AppState>) -> Result<(), ApiError> {
    set_names(&state.ready()?.data_dir, &names)?;
    Ok(())
}
