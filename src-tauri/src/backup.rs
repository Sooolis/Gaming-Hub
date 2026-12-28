use crate::playtime::Session;
use crate::{Game, desktop, games_file, get_games};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize, Deserialize)]
struct Cover {
    original: String,
    extension: String,
    data: String,
}

#[derive(Serialize, Deserialize)]
struct Backup {
    version: u32,
    games: Vec<Game>,
    sessions: Vec<Session>,
    legacy_totals: HashMap<String, u64>,
    preferences: Value,
    desktop: desktop::Settings,
    covers: Vec<Cover>,
}

fn read_json<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn create(app: &AppHandle, preferences: Value) -> Result<Backup, String> {
    let file = games_file(app)?;
    let dir = file.parent().ok_or("Dossier introuvable")?;
    let games = get_games(app.clone())?;
    let cover_root = dir.join("covers").canonicalize().ok();
    let mut paths: Vec<String> = games.iter().filter_map(|g| g.image.clone()).collect();
    if let Some(banner) = preferences
        .pointer("/appearance/banner")
        .and_then(Value::as_str)
    {
        paths.push(banner.into());
    }
    paths.sort();
    paths.dedup();
    let mut covers = Vec::new();
    for original in paths {
        let path = PathBuf::from(&original);
        let Ok(resolved) = path.canonicalize() else {
            continue;
        };
        if !cover_root
            .as_ref()
            .is_some_and(|root| resolved.starts_with(root))
        {
            continue;
        }
        let Some(extension) = path
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_lowercase)
        else {
            continue;
        };
        if !["png", "jpg", "jpeg", "webp"].contains(&extension.as_str()) {
            continue;
        }
        if !std::fs::metadata(&resolved).is_ok_and(|m| m.len() <= 15_000_000) {
            continue;
        }
        if let Ok(bytes) = std::fs::read(resolved) {
            covers.push(Cover {
                original,
                extension,
                data: STANDARD.encode(bytes),
            });
        }
    }
    Ok(Backup {
        version: 1,
        games,
        sessions: crate::playtime::sessions(&dir.join("activity.json")),
        legacy_totals: read_json(&dir.join("playtime.json")),
        preferences,
        desktop: desktop::load(app),
        covers,
    })
}

#[tauri::command]
pub async fn export_backup(app: AppHandle, preferences: Value) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = app
            .dialog()
            .file()
            .add_filter("Sauvegarde Gaming Hub", &["json"])
            .set_file_name("gaming-hub-sauvegarde.json")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(|e| e.to_string())?;
        let data =
            serde_json::to_vec_pretty(&create(&app, preferences)?).map_err(|e| e.to_string())?;
        std::fs::write(path, data).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn import_backup(app: AppHandle) -> Result<Option<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = app
            .dialog()
            .file()
            .add_filter("Sauvegarde Gaming Hub", &["json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        if crate::playtime::is_active() {
            return Err("Termine les sessions suivies avant la restauration.".into());
        }
        let path = path.into_path().map_err(|e| e.to_string())?;
        if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > 200_000_000 {
            return Err("Sauvegarde trop volumineuse.".into());
        }
        let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
        let mut backup: Backup = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        if backup.version != 1 {
            return Err("Version de sauvegarde inconnue.".into());
        }
        let file = games_file(&app)?;
        let dir = file.parent().ok_or("Dossier introuvable")?;
        let cover_dir = dir.join("covers");
        std::fs::create_dir_all(&cover_dir).map_err(|e| e.to_string())?;
        let mut decoded = Vec::new();
        for cover in &backup.covers {
            if !["png", "jpg", "jpeg", "webp"].contains(&cover.extension.as_str()) {
                return Err("Format de jaquette inconnu.".into());
            }
            decoded.push(STANDARD.decode(&cover.data).map_err(|e| e.to_string())?);
        }
        // Preserve the current library before replacing its files.
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let previous = dir.join(format!("avant-restauration-{stamp}"));
        std::fs::create_dir_all(&previous).map_err(|e| e.to_string())?;
        for name in [
            "games.json",
            "activity.json",
            "playtime.json",
            "desktop-settings.json",
        ] {
            let source = dir.join(name);
            if source.is_file() {
                std::fs::copy(source, previous.join(name)).map_err(|e| e.to_string())?;
            }
        }
        let mut remap = HashMap::new();
        for (index, (cover, bytes)) in backup.covers.iter().zip(decoded).enumerate() {
            let destination =
                cover_dir.join(format!("restaure-{stamp}-{index}.{}", cover.extension));
            std::fs::write(&destination, bytes).map_err(|e| e.to_string())?;
            remap.insert(
                cover.original.clone(),
                destination.to_string_lossy().into_owned(),
            );
        }
        for game in &mut backup.games {
            if let Some(image) = &game.image {
                game.image = remap.get(image).cloned();
            }
        }
        if let Some(banner) = backup
            .preferences
            .pointer("/appearance/banner")
            .and_then(Value::as_str)
            .map(str::to_owned)
        {
            backup.preferences["appearance"]["banner"] = remap
                .get(&banner)
                .cloned()
                .map(Value::String)
                .unwrap_or(Value::Null);
        }
        for (name, data) in [
            ("games.json", serde_json::to_vec_pretty(&backup.games)),
            ("activity.json", serde_json::to_vec_pretty(&backup.sessions)),
            (
                "playtime.json",
                serde_json::to_vec_pretty(&backup.legacy_totals),
            ),
        ] {
            std::fs::write(dir.join(name), data.map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        }
        desktop::save_desktop_settings(app.clone(), backup.desktop)?;
        Ok(Some(backup.preferences))
    })
    .await
    .map_err(|e| e.to_string())?
}
