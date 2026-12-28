use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledGame {
    pub name: String,
    pub path: String,
    pub store: String,
    pub launch_uri: Option<String>,
}

// Steam's text manifests use quoted key/value pairs and escaped backslashes.
fn vdf_strings(line: &str) -> Vec<String> {
    let mut values = Vec::new();
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c != '"' {
            continue;
        }
        let mut value = String::new();
        while let Some(c) = chars.next() {
            match c {
                '"' => break,
                '\\' => match chars.next() {
                    Some('\\') => value.push('\\'),
                    Some('"') => value.push('"'),
                    Some(other) => {
                        value.push('\\');
                        value.push(other);
                    }
                    None => break,
                },
                _ => value.push(c),
            }
        }
        values.push(value);
    }
    values
}

fn vdf_value(text: &str, key: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let values = vdf_strings(line);
        if values.len() >= 2 && values[0].eq_ignore_ascii_case(key) {
            Some(values[1].clone())
        } else {
            None
        }
    })
}

pub fn is_non_game(name: &str) -> bool {
    let title = name.trim().to_lowercase();
    let title = title.trim_end_matches(['®', '™', ' ']);
    let exact = [
        "steamworks common redistributables",
        "steamworks community",
        "steamworks sdk",
        "steamvr",
        "steam community",
        "steam input",
    ];
    exact.contains(&title)
        || title.ends_with(" dedicated server")
        || title.ends_with(" dedicated server tool")
        || title.ends_with(" dedicated server tools")
        || title.ends_with(" sdk")
        || title.ends_with(" benchmark")
        || title.starts_with("steam linux runtime")
        || (title.starts_with("proton ")
            && title[7..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_digit()))
        || title.starts_with("proton experimental")
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteamUpdateCheck {
    pub id: String,
    pub path: String,
    pub launch_uri: Option<String>,
}

pub fn steam_updates(games: Vec<SteamUpdateCheck>) -> Vec<String> {
    games
        .into_iter()
        .filter_map(|game| {
            let uri = game.launch_uri.as_deref().unwrap_or(&game.path);
            let id = uri.strip_prefix("steam://rungameid/")?;
            if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let apps = Path::new(&game.path).ancestors().nth(2)?;
            let manifest = fs::read_to_string(apps.join(format!("appmanifest_{id}.acf"))).ok()?;
            let flags = vdf_value(&manifest, "StateFlags")?.parse::<u32>().ok()?;
            if flags & 2 != 0 { Some(game.id) } else { None }
        })
        .collect()
}

fn add_steam(root: &Path, games: &mut Vec<InstalledGame>) {
    let mut libraries = vec![root.to_path_buf()];
    if let Ok(text) = fs::read_to_string(root.join("steamapps/libraryfolders.vdf")) {
        for line in text.lines() {
            let values = vdf_strings(line);
            if values.len() < 2 {
                continue;
            }
            if values[0].eq_ignore_ascii_case("path")
                || (values[0].chars().all(|c| c.is_ascii_digit())
                    && Path::new(&values[1]).is_absolute())
            {
                let path = PathBuf::from(&values[1]);
                if !libraries.contains(&path) {
                    libraries.push(path);
                }
            }
        }
    }
    for library in libraries {
        let apps = library.join("steamapps");
        let Ok(entries) = fs::read_dir(&apps) else {
            continue;
        };
        for entry in entries.flatten() {
            let file = entry.file_name().to_string_lossy().to_string();
            if !file.starts_with("appmanifest_") || !file.ends_with(".acf") {
                continue;
            }
            let Ok(text) = fs::read_to_string(entry.path()) else {
                continue;
            };
            let (Some(id), Some(name), Some(folder)) = (
                vdf_value(&text, "appid"),
                vdf_value(&text, "name"),
                vdf_value(&text, "installdir"),
            ) else {
                continue;
            };
            let install_path = apps.join("common").join(&folder);
            if !id.chars().all(|c| c.is_ascii_digit())
                || id == "228980"
                || is_non_game(&name)
                || !install_path.is_dir()
            {
                continue;
            }
            games.push(InstalledGame {
                name,
                path: install_path.to_string_lossy().into_owned(),
                store: "Steam".into(),
                launch_uri: Some(format!("steam://rungameid/{id}")),
            });
        }
    }
}

fn add_epic(manifests: &Path, games: &mut Vec<InstalledGame>) {
    let Ok(entries) = fs::read_dir(manifests) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.path().extension().and_then(|v| v.to_str()) != Some("item") {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else {
            continue;
        };
        let Ok(data) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
            continue;
        };
        let field = |key: &str| {
            data.get(key)
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
        };
        let (Some(name), Some(app), Some(location), Some(exe)) = (
            field("DisplayName"),
            field("AppName"),
            field("InstallLocation"),
            field("LaunchExecutable"),
        ) else {
            continue;
        };
        if !Path::new(location).join(exe.replace('/', "\\")).is_file() {
            continue;
        }
        games.push(InstalledGame {
            name: name.into(),
            path: location.into(),
            store: "Epic Games".into(),
            launch_uri: Some(format!(
                "com.epicgames.launcher://apps/{app}?action=launch&silent=true"
            )),
        });
    }
}

fn add_epic_install_list(file: &Path, games: &mut Vec<InstalledGame>) {
    let Ok(bytes) = fs::read(file) else { return };
    let Ok(data) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return;
    };
    let Some(entries) = data.get("InstallationList").and_then(|v| v.as_array()) else {
        return;
    };
    for entry in entries {
        let Some(app) = entry
            .get("AppName")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(location) = entry.get("InstallLocation").and_then(|v| v.as_str()) else {
            continue;
        };
        let dir = Path::new(location);
        if !dir.is_dir() {
            continue;
        }
        let name = entry
            .get("DisplayName")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| dir.file_name().map(|s| s.to_string_lossy().into_owned()));
        let Some(name) = name else { continue };
        games.push(InstalledGame {
            name,
            path: location.into(),
            store: "Epic Games".into(),
            launch_uri: Some(format!(
                "com.epicgames.launcher://apps/{app}?action=launch&silent=true"
            )),
        });
    }
}

fn add_epic_folders(games: &mut Vec<InstalledGame>) {
    for letter in b'C'..=b'Z' {
        let drive = PathBuf::from(format!("{}:\\", letter as char));
        for root in [
            drive.clone(),
            drive.join("Epic Games"),
            drive.join("EpicGames"),
            drive.join("Games"),
        ] {
            let Ok(entries) = fs::read_dir(root) else {
                continue;
            };
            for entry in entries.flatten() {
                let dir = entry.path();
                if !dir.join(".egstore").is_dir() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                // Fortnite has a known Epic launch ID. Other folders may only expose an executable.
                let launch_uri = if name.eq_ignore_ascii_case("Fortnite") {
                    "com.epicgames.launcher://apps/Fortnite?action=launch&silent=true".to_owned()
                } else {
                    let Some(exe) = crate::platforms::game_executable(&dir, &name) else {
                        continue;
                    };
                    exe.to_string_lossy().into_owned()
                };
                games.push(InstalledGame {
                    name,
                    path: dir.to_string_lossy().into_owned(),
                    store: "Epic Games".into(),
                    launch_uri: Some(launch_uri),
                });
            }
        }
    }
}

fn riot_config() -> Option<serde_json::Value> {
    let path =
        PathBuf::from(std::env::var_os("ProgramData")?).join("Riot Games/RiotClientInstalls.json");
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

pub fn riot_league_game_path() -> Option<String> {
    let config = riot_config()?;
    let installs = config.get("associated_client")?.as_object()?;
    installs
        .keys()
        .map(Path::new)
        .find(|path| riot_product(path) == Some("league_of_legends") && path.join("Game").is_dir())
        .map(|path| path.join("Game").to_string_lossy().into_owned())
}

fn riot_product(path: &Path) -> Option<&'static str> {
    let parts: Vec<_> = path
        .iter()
        .map(|p| p.to_string_lossy().to_lowercase())
        .collect();
    if parts.iter().any(|p| p == "valorant") {
        Some("valorant")
    } else if parts.iter().any(|p| p == "teamfight tactics") {
        Some("teamfight_tactics")
    } else if parts.iter().any(|p| p == "league of legends") {
        Some("league_of_legends")
    } else {
        None
    }
}

fn add_riot(games: &mut Vec<InstalledGame>) {
    let Some(config) = riot_config() else { return };
    let Some(installs) = config.get("associated_client").and_then(|v| v.as_object()) else {
        return;
    };
    for location in installs.keys() {
        let path = Path::new(location);
        if !path.is_dir() {
            continue;
        }
        let Some(product) = riot_product(path) else {
            continue;
        };
        let Some(name) = path.iter().find_map(|part| {
            let part = part.to_string_lossy();
            if ["League of Legends", "Teamfight Tactics", "VALORANT"]
                .iter()
                .any(|title| part.eq_ignore_ascii_case(title))
            {
                Some(part.into_owned())
            } else {
                None
            }
        }) else {
            continue;
        };
        games.push(InstalledGame {
            name,
            path: path.to_string_lossy().into_owned(),
            store: "Riot Games".into(),
            launch_uri: Some(format!("riot://launch/{product}")),
        });
    }
}

pub fn launch_riot(product: &str) -> Result<(), String> {
    if !matches!(
        product,
        "league_of_legends" | "teamfight_tactics" | "valorant"
    ) {
        return Err("Produit Riot inconnu".into());
    }
    let config = riot_config().ok_or("Configuration Riot introuvable")?;
    let associated = config
        .get("associated_client")
        .and_then(|v| v.as_object())
        .into_iter()
        .flat_map(|map| map.iter())
        .filter(|(path, _)| riot_product(Path::new(path)) == Some(product))
        .filter_map(|(_, client)| client.as_str());
    let fallback = ["rc_live", "rc_default"]
        .into_iter()
        .filter_map(|key| config.get(key).and_then(|v| v.as_str()));
    let client = associated
        .chain(fallback)
        .find(|path| Path::new(path).is_file())
        .ok_or("Client Riot introuvable")?;
    // TFT on PC opens through the League client.
    let launch_product = if product == "teamfight_tactics" {
        "league_of_legends"
    } else {
        product
    };
    std::process::Command::new(client)
        .arg(format!("--launch-product={launch_product}"))
        .arg("--launch-patchline=live")
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn normalized(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn add_ubisoft(root: &Path, games: &mut Vec<InstalledGame>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten().filter(|e| e.path().is_dir()) {
        let name = entry.file_name().to_string_lossy().to_string();
        let title = normalized(&name);
        if title.is_empty() {
            continue;
        }
        let mut matches = Vec::new();
        for folder in [
            entry.path(),
            entry.path().join("bin"),
            entry.path().join("bin64"),
        ] {
            let Ok(files) = fs::read_dir(folder) else {
                continue;
            };
            for file in files.flatten() {
                let path = file.path();
                if !path.is_file()
                    || !path
                        .extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
                {
                    continue;
                }
                let stem = path.file_stem().unwrap_or_default().to_string_lossy();
                let candidate = normalized(&stem);
                if candidate == title || (candidate.len() >= 4 && title.starts_with(&candidate)) {
                    matches.push(path);
                }
            }
        }
        if let Some(path) = matches.first() {
            games.push(InstalledGame {
                name,
                path: path.to_string_lossy().into_owned(),
                store: "Ubisoft".into(),
                launch_uri: None,
            });
        }
    }
}

pub fn discover() -> Vec<InstalledGame> {
    let mut games = Vec::new();
    let mut steam_roots = Vec::new();
    if let Some(root) = std::env::var_os("STEAM_PATH") {
        steam_roots.push(PathBuf::from(root));
    }
    if let Some(root) = std::env::var_os("UBISOFT_GAMES_PATH") {
        add_ubisoft(&PathBuf::from(root), &mut games);
    }
    let mut program_dirs = Vec::new();
    for key in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Some(dir) = std::env::var_os(key) {
            program_dirs.push(PathBuf::from(dir));
        }
    }
    for dir in &program_dirs {
        steam_roots.push(dir.join("Steam"));
        add_ubisoft(&dir.join("Ubisoft/Ubisoft Game Launcher/games"), &mut games);
        add_ubisoft(&dir.join("Ubisoft/Games"), &mut games);
    }
    for root in steam_roots {
        add_steam(&root, &mut games);
    }
    if let Some(dir) = std::env::var_os("ProgramData") {
        let dir = PathBuf::from(dir);
        add_epic(
            &dir.join("Epic/EpicGamesLauncher/Data/Manifests"),
            &mut games,
        );
        add_epic_install_list(
            &dir.join("Epic/UnrealEngineLauncher/LauncherInstalled.dat"),
            &mut games,
        );
    }
    add_epic_folders(&mut games);
    add_riot(&mut games);
    crate::platforms::discover_extra(&mut games);
    // Some launchers refer to the same installation. Prefer the first store found.
    let mut seen = std::collections::HashSet::new();
    games.retain(|game| {
        if is_non_game(&game.name) {
            return false;
        }
        let path = Path::new(&game.path)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(&game.path));
        seen.insert(path.to_string_lossy().to_lowercase())
    });
    games
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "Reads the local game installations"]
    fn local_discovery_summary() {
        for game in discover() {
            println!("{} | {} | {}", game.store, game.name, game.path);
        }
    }

    #[test]
    fn reads_steam_manifest_values() {
        let manifest = "\"AppState\"\n{\n  \"appid\" \"123\"\n  \"name\" \"Example Game\"\n}";
        assert_eq!(vdf_value(manifest, "appid").as_deref(), Some("123"));
        assert_eq!(vdf_value(manifest, "name").as_deref(), Some("Example Game"));
    }

    #[test]
    fn reads_escaped_library_paths() {
        let values = vdf_strings(r#""path" "D:\\SteamLibrary""#);
        assert_eq!(values, vec!["path", r"D:\SteamLibrary"]);
    }

    #[test]
    fn filters_tools_and_servers() {
        for name in [
            "Steamworks Common Redistributables",
            "Palworld Dedicated Server",
            "Steam Linux Runtime 3.0",
            "Proton 9.0",
        ] {
            assert!(is_non_game(name), "{name}");
        }
        for name in [
            "Palworld",
            "War Thunder",
            "The Stanley Parable",
            "Teamfight Tactics",
        ] {
            assert!(!is_non_game(name), "{name}");
        }
    }
}
