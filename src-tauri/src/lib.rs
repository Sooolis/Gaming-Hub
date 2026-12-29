
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
mod discovery;
mod platforms;
mod playtime;
mod desktop;
mod backup;
mod catalog;
mod artwork;
mod updates;

#[tauri::command]
async fn discover_games() -> Result<Vec<discovery::InstalledGame>, String> {
    tauri::async_runtime::spawn_blocking(discovery::discover)
        .await
        .map_err(|e| e.to_string())
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Game {
    id: String,
    name: String,
    path: String,
    launch_uri: Option<String>,
    favorite: bool,
    last_played: Option<u64>,
    image: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    collection_ids: Vec<String>,
    #[serde(default)]
    store: Option<String>,
}

fn games_file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;

    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    Ok(dir.join("games.json"))
}

#[tauri::command]
async fn download_igdb_cover(
    app: tauri::AppHandle,
    image_id: String,
) -> Result<String, String> {
    let client = reqwest::Client::new();

    let url = format!(
        "https://images.igdb.com/igdb/image/upload/t_cover_big/{}.jpg",
        image_id
    );

    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;

    let bytes = response.bytes().await.map_err(|e| e.to_string())?;

    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let covers_dir = dir.join("covers");

    fs::create_dir_all(&covers_dir).map_err(|e| e.to_string())?;

    let destination = covers_dir.join(format!("{}.jpg", image_id));

    fs::write(&destination, bytes).map_err(|e| e.to_string())?;

    Ok(destination.to_string_lossy().to_string())
}

#[tauri::command]
fn get_games(app: tauri::AppHandle) -> Result<Vec<Game>, String> {
    let file = games_file(&app)?;

    if !file.exists() {
        return Ok(Vec::new());
    }

    let content = fs::read_to_string(file).map_err(|e| e.to_string())?;

    let mut games: Vec<Game> = serde_json::from_str(&content).map_err(|e| e.to_string())?;
    games.retain(|game| {
        let steam_entry = game.launch_uri.as_deref().is_some_and(|uri| uri.starts_with("steam://rungameid/"))
            || game.path.starts_with("steam://rungameid/");
        !(steam_entry && discovery::is_non_game(&game.name))
    });
    Ok(games)
}

#[tauri::command]
fn save_games(app: tauri::AppHandle, games: Vec<Game>) -> Result<(), String> {
    let file = games_file(&app)?;

    let content = serde_json::to_string_pretty(&games)
        .map_err(|e| e.to_string())?;

    fs::write(file, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn launch_game(app: tauri::AppHandle, path: String) -> Result<(), String> {
    if let Some(product) = path.strip_prefix("battle://launch/") {
        return platforms::launch_battle(product);
    }
    if let Some(product) = path.strip_prefix("riot://launch/") {
        return discovery::launch_riot(product);
    }
    if path.starts_with("steam://rungameid/") || path.starts_with("com.epicgames.launcher://apps/") || path.starts_with("uplay://launch/") {
        return app.opener().open_url(path, None::<&str>).map_err(|e| e.to_string());
    }
    if !std::path::Path::new(&path).is_file() {
        return Err("Fichier du jeu introuvable".into());
    }

    std::process::Command::new(path)
        .spawn()
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
fn launch_tracked_game(app: tauri::AppHandle, path: String, game_id: String, installation: String) -> Result<(), String> {
    let file = games_file(&app)?.with_file_name("activity.json");
    let tracking_path = if path == "riot://launch/teamfight_tactics" {
        discovery::riot_league_game_path().unwrap_or(installation)
    } else { installation };
    launch_game(app.clone(), path)?;
    playtime::start(file, game_id, tracking_path, move || {
        let _ = app.emit("playtime-changed", ());
    });
    Ok(())
}

#[tauri::command]
fn get_play_times(app: tauri::AppHandle) -> Result<std::collections::HashMap<String, u64>, String> {
    let file = games_file(&app)?;
    Ok(playtime::totals(&file.with_file_name("playtime.json"), &file.with_file_name("activity.json")))
}

#[tauri::command]
fn get_play_sessions(app: tauri::AppHandle) -> Result<Vec<playtime::Session>, String> {
    Ok(playtime::sessions(&games_file(&app)?.with_file_name("activity.json")))
}

#[tauri::command]
fn get_steam_updates(games: Vec<discovery::SteamUpdateCheck>) -> Vec<String> {
    discovery::steam_updates(games)
}


#[tauri::command]
fn save_twitch_credentials(client_id: String, client_secret: String) -> Result<(), String> {
    let id_entry = keyring::Entry::new("gaming-hub", "twitch_client_id")
        .map_err(|e| e.to_string())?;

    let secret_entry = keyring::Entry::new("gaming-hub", "twitch_client_secret")
        .map_err(|e| e.to_string())?;

    id_entry.set_password(&client_id)
        .map_err(|e| e.to_string())?;

    secret_entry.set_password(&client_secret)
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
fn has_twitch_credentials() -> Result<bool, String> {
    let id_entry = keyring::Entry::new("gaming-hub", "twitch_client_id")
        .map_err(|e| e.to_string())?;

    let secret_entry = keyring::Entry::new("gaming-hub", "twitch_client_secret")
        .map_err(|e| e.to_string())?;

    Ok(
        id_entry.get_password().is_ok()
        && secret_entry.get_password().is_ok()
    )
}

#[derive(serde::Serialize, serde::Deserialize)]
struct IgdbCover {
    image_id: String,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct IgdbGame {
    id: u64,
    name: String,
    cover: Option<IgdbCover>,
}

#[derive(serde::Deserialize)]
struct TwitchToken {
    access_token: String,
}

#[tauri::command]
async fn search_igdb_games(name: String) -> Result<Vec<IgdbGame>, String> {
    let client_id = keyring::Entry::new("gaming-hub", "twitch_client_id")
        .map_err(|e| e.to_string())?
        .get_password()
        .map_err(|e| e.to_string())?;

    let client_secret = keyring::Entry::new("gaming-hub", "twitch_client_secret")
        .map_err(|e| e.to_string())?
        .get_password()
        .map_err(|e| e.to_string())?;

    let client = reqwest::Client::new();

    let token: TwitchToken = client
        .post("https://id.twitch.tv/oauth2/token")
        .form(&[
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("grant_type", "client_credentials"),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let query = format!(
        "search \"{}\"; fields name,cover.image_id; limit 8;",
        name.replace('"', "")
    );

    let response = client
    .post("https://api.igdb.com/v4/games")
    .header("Client-ID", &client_id)
    .bearer_auth(token.access_token)
    .body(query)
    .send()
    .await
    .map_err(|e| e.to_string())?;

let status = response.status();
let body = response.text().await.map_err(|e| e.to_string())?;

println!("IGDB status : {}", status);
println!("IGDB réponse : {}", body);

if !status.is_success() {
    return Err(format!("IGDB HTTP {} : {}", status, body));
}

let games: Vec<IgdbGame> =
    serde_json::from_str(&body).map_err(|e| format!("JSON IGDB invalide : {} | {}", e, body))?;
    println!("Résultats IGDB : {:?}", games.len());
    Ok(games)
}


#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            desktop::setup_tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if desktop::load(window.app_handle()).close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            discover_games,
            launch_tracked_game,
            get_play_times,
            get_play_sessions,
            get_steam_updates,
            desktop::get_desktop_settings,
            desktop::save_desktop_settings,
            desktop::toggle_fullscreen,
            backup::export_backup,
            backup::import_backup,
            catalog::default_cover,
            updates::default_update_repository,
            updates::app_version,
            updates::check_app_update,
            updates::open_app_update,
            get_games,
save_games,
launch_game,
save_twitch_credentials,
has_twitch_credentials,
search_igdb_games,
download_igdb_cover,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
