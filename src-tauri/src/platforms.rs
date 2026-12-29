use crate::discovery::InstalledGame;
use std::fs;
use std::path::{Path, PathBuf};

fn normalized(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

// Prefer a matching game executable, and skip installers and support programs.
pub(crate) fn game_executable(root: &Path, name: &str) -> Option<PathBuf> {
    let title = normalized(name);
    let mut folders = vec![(root.to_path_buf(), 0)];
    let mut candidates = Vec::new();
    let mut visited = 0;
    while let Some((folder, depth)) = folders.pop() {
        let Ok(entries) = fs::read_dir(folder) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > 1500 {
                break;
            }
            let path = entry.path();
            if path.is_dir() && depth < 2 {
                let dir = normalized(&entry.file_name().to_string_lossy());
                if ![
                    "redist",
                    "directx",
                    "support",
                    "installer",
                    "installers",
                    "_commonredist",
                ]
                .iter()
                .any(|s| normalized(s) == dir)
                {
                    folders.push((path, depth + 1));
                }
            } else if path.is_file()
                && path
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
            {
                let stem = normalized(&path.file_stem().unwrap_or_default().to_string_lossy());
                if [
                    "unins",
                    "setup",
                    "install",
                    "launcher",
                    "crash",
                    "report",
                    "redistribut",
                    "benchmark",
                    "config",
                    "updat",
                ]
                .iter()
                .any(|s| stem.contains(s))
                {
                    continue;
                }
                let score = if stem == title {
                    3
                } else if stem.len() >= 4 && (title.contains(&stem) || stem.contains(&title)) {
                    2
                } else {
                    0
                };
                if score > 0 {
                    candidates.push((score, depth, path));
                }
            }
        }
        if visited > 1500 {
            break;
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    candidates.into_iter().next().map(|(_, _, path)| path)
}

fn add_directory(name: &str, root: &Path, store: &str, games: &mut Vec<InstalledGame>) {
    if name.trim().is_empty() || !root.is_dir() {
        return;
    }
    let Some(exe) = game_executable(root, name) else {
        return;
    };
    games.push(InstalledGame {
        name: name.into(),
        path: root.to_string_lossy().into_owned(),
        store: store.into(),
        launch_uri: Some(exe.to_string_lossy().into_owned()),
    });
}

#[cfg(windows)]
fn registry_games(games: &mut Vec<InstalledGame>) {
    use winreg::{RegKey, enums::*};
    let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
    let user = RegKey::predef(HKEY_CURRENT_USER);
    for view in [KEY_WOW64_32KEY, KEY_WOW64_64KEY] {
        let flags = KEY_READ | view;
        if let Ok(root) =
            machine.open_subkey_with_flags(r"SOFTWARE\Ubisoft\Launcher\Installs", flags)
        {
            for id in root
                .enum_keys()
                .flatten()
                .filter(|id| id.chars().all(|c| c.is_ascii_digit()))
            {
                let Ok(key) = root.open_subkey(&id) else {
                    continue;
                };
                let Ok(location) = key.get_value::<String, _>("InstallDir") else {
                    continue;
                };
                let dir = PathBuf::from(location);
                if !dir.is_dir() {
                    continue;
                }
                let name = machine.open_subkey_with_flags(
                    format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\UPlay Install {id}"), flags
                ).ok().and_then(|key| key.get_value::<String, _>("DisplayName").ok())
                    .unwrap_or_else(|| dir.file_name().unwrap_or_default().to_string_lossy().into_owned());
                games.push(InstalledGame {
                    name,
                    path: dir.to_string_lossy().into_owned(),
                    store: "Ubisoft".into(),
                    launch_uri: Some(format!("uplay://launch/{id}/0")),
                });
            }
        }
        for (registry_path, store, location_keys) in [
            (
                r"SOFTWARE\EA Games",
                "EA",
                &["Install Dir", "InstallLocation", "InstallPath"][..],
            ),
            (
                r"SOFTWARE\Origin Games",
                "EA",
                &["Install Dir", "InstallLocation", "InstallPath"][..],
            ),
            (
                r"SOFTWARE\Rockstar Games",
                "Rockstar",
                &["InstallFolder", "InstallLocation"][..],
            ),
        ] {
            let Ok(root) = machine.open_subkey_with_flags(registry_path, flags) else {
                continue;
            };
            for name in root.enum_keys().flatten() {
                if ["launcher", "social club", "rockstar games social club"]
                    .iter()
                    .any(|s| name.to_lowercase().contains(s))
                {
                    continue;
                }
                let Ok(key) = root.open_subkey(&name) else {
                    continue;
                };
                if let Some(location) = location_keys
                    .iter()
                    .find_map(|field| key.get_value::<String, _>(field).ok())
                {
                    add_directory(&name, Path::new(&location), store, games);
                }
            }
        }
        // GOG records the installed path and launch executable per game.
        if let Ok(root) = machine.open_subkey_with_flags(r"SOFTWARE\GOG.com\Games", flags) {
            for id in root.enum_keys().flatten() {
                let Ok(key) = root.open_subkey(&id) else {
                    continue;
                };
                let Ok(name) = key.get_value::<String, _>("gameName") else {
                    continue;
                };
                let Ok(location) = key.get_value::<String, _>("path") else {
                    continue;
                };
                let dir = PathBuf::from(location);
                let exe = key
                    .get_value::<String, _>("exe")
                    .ok()
                    .map(|s| dir.join(s.trim_matches('"')))
                    .filter(|p| p.is_file())
                    .or_else(|| game_executable(&dir, &name));
                if let Some(exe) = exe {
                    games.push(InstalledGame {
                        name,
                        path: dir.to_string_lossy().into_owned(),
                        store: "GOG".into(),
                        launch_uri: Some(exe.to_string_lossy().into_owned()),
                    });
                }
            }
        }
        // Installed-program entries provide locations for many EA, Ubisoft and Rockstar titles.
        for hive in [&machine, &user] {
            let Ok(root) = hive.open_subkey_with_flags(
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
                flags,
            ) else {
                continue;
            };
            for id in root.enum_keys().flatten() {
                let Ok(key) = root.open_subkey(&id) else {
                    continue;
                };
                let Ok(name) = key.get_value::<String, _>("DisplayName") else {
                    continue;
                };
                let publisher = key
                    .get_value::<String, _>("Publisher")
                    .unwrap_or_default()
                    .to_lowercase();
                let id_lower = id.to_lowercase();
                let store =
                    if id_lower.starts_with("uplay install") || publisher.contains("ubisoft") {
                        "Ubisoft"
                    } else if publisher.contains("electronic arts") || publisher == "ea" {
                        "EA"
                    } else if publisher.contains("rockstar games") {
                        "Rockstar"
                    } else if publisher.contains("blizzard entertainment")
                        || publisher.contains("activision blizzard")
                    {
                        "Battle.net"
                    } else {
                        continue;
                    };
                if name.to_lowercase().contains("launcher")
                    || name.to_lowercase().contains("desktop")
                    || name.to_lowercase().contains("redistributable")
                {
                    continue;
                }
                if let Ok(location) = key.get_value::<String, _>("InstallLocation") {
                    add_directory(&name, Path::new(location.trim_matches('"')), store, games);
                }
            }
        }
    }
}

#[cfg(not(windows))]
fn registry_games(_: &mut Vec<InstalledGame>) {}

pub(crate) fn xml_attribute(xml: &str, tag: &[u8], attribute: &[u8]) -> Option<String> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(xml);
    loop {
        match reader.read_event().ok()? {
            Event::Start(e) | Event::Empty(e) if e.name().as_ref().as_bytes() == tag => {
                for attr in e.attributes().flatten() {
                    if attr.key.as_ref().as_bytes() == attribute {
                        return attr
                            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .ok()
                            .map(|v| v.into_owned());
                    }
                }
            }
            Event::Eof => return None,
            _ => {}
        }
    }
}

fn xbox_games(games: &mut Vec<InstalledGame>) {
    for letter in b'C'..=b'Z' {
        let root = PathBuf::from(format!("{}:\\XboxGames", letter as char));
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let content = entry.path().join("Content");
            let Ok(xml) = fs::read_to_string(content.join("MicrosoftGame.config")) else {
                continue;
            };
            let name = xml_attribute(&xml, b"ShellVisuals", b"DefaultDisplayName")
                .filter(|s| !s.starts_with("ms-resource:"))
                .unwrap_or_else(|| entry.file_name().to_string_lossy().into_owned());
            if let Some(exe) = xml_attribute(&xml, b"Executable", b"Name") {
                let path = content.join(exe);
                if path.is_file() {
                    games.push(InstalledGame {
                        name,
                        path: content.to_string_lossy().into_owned(),
                        store: "Xbox".into(),
                        launch_uri: Some(path.to_string_lossy().into_owned()),
                    });
                }
            }
        }
    }
}

fn quoted_identifier(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

fn amazon_games(games: &mut Vec<InstalledGame>) {
    let Some(local) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    let file = PathBuf::from(local).join("Amazon Games/Data/Games/Sql/GameInstallInfo.sqlite");
    let Ok(db) =
        rusqlite::Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
    else {
        return;
    };
    let Ok(mut tables) = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'") else {
        return;
    };
    let Ok(names) = tables.query_map([], |r| r.get::<_, String>(0)) else {
        return;
    };
    for table in names.flatten() {
        let Ok(mut columns) =
            db.prepare(&format!("PRAGMA table_info({})", quoted_identifier(&table)))
        else {
            continue;
        };
        let Ok(rows) = columns.query_map([], |r| r.get::<_, String>(1)) else {
            continue;
        };
        let fields: Vec<String> = rows.flatten().collect();
        let find = |options: &[&str]| {
            fields
                .iter()
                .find(|f| options.contains(&normalized(f).as_str()))
        };
        let (Some(name), Some(location)) = (
            find(&["gamename", "title", "name", "displayname", "producttitle"]),
            find(&[
                "installlocation",
                "installdirectory",
                "installpath",
                "gamedirectory",
                "path",
            ]),
        ) else {
            continue;
        };
        let sql = format!(
            "SELECT {}, {} FROM {}",
            quoted_identifier(name),
            quoted_identifier(location),
            quoted_identifier(&table)
        );
        let Ok(mut query) = db.prepare(&sql) else {
            continue;
        };
        let Ok(rows) =
            query.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        else {
            continue;
        };
        for (name, location) in rows.flatten() {
            add_directory(&name, Path::new(&location), "Amazon Games", games);
        }
    }
}

// Read the length-delimited fields used by Battle.net's product.db.
fn proto_fields(mut bytes: &[u8]) -> Option<Vec<(u64, &[u8])>> {
    fn varint(bytes: &mut &[u8]) -> Option<u64> {
        let mut value = 0u64;
        for shift in (0..70).step_by(7) {
            let (&b, rest) = bytes.split_first()?;
            *bytes = rest;
            if shift >= 64 {
                return None;
            }
            value |= u64::from(b & 127) << shift;
            if b & 128 == 0 {
                return Some(value);
            }
        }
        None
    }
    let mut fields = Vec::new();
    while !bytes.is_empty() {
        let tag = varint(&mut bytes)?;
        match tag & 7 {
            0 => {
                varint(&mut bytes)?;
            }
            1 => {
                bytes = bytes.get(8..)?;
            }
            2 => {
                let len = usize::try_from(varint(&mut bytes)?).ok()?;
                let value = bytes.get(..len)?;
                fields.push((tag >> 3, value));
                bytes = bytes.get(len..)?;
            }
            5 => {
                bytes = bytes.get(4..)?;
            }
            _ => return None,
        }
    }
    Some(fields)
}

fn battle_title(code: &str) -> Option<&'static str> {
    match code {
        "wow" => Some("World of Warcraft"),
        "wow_classic" => Some("World of Warcraft Classic"),
        "pro" => Some("Overwatch 2"),
        "fen" => Some("Diablo IV"),
        "d3" => Some("Diablo III"),
        "osi" => Some("Diablo II Resurrected"),
        "wtcg" => Some("Hearthstone"),
        "s1" => Some("StarCraft"),
        "s2" => Some("StarCraft II"),
        "w3" => Some("Warcraft III"),
        "hero" => Some("Heroes of the Storm"),
        "lazarus" => Some("Call of Duty"),
        _ => None,
    }
}

fn battle_games(games: &mut Vec<InstalledGame>) {
    let Some(data) = std::env::var_os("ProgramData") else {
        return;
    };
    let Ok(bytes) = fs::read(PathBuf::from(data).join("Battle.net/Agent/product.db")) else {
        return;
    };
    let Some(fields) = proto_fields(&bytes) else {
        return;
    };
    for (_, install) in fields.into_iter().filter(|(tag, _)| *tag == 1) {
        let Some(fields) = proto_fields(install) else {
            continue;
        };
        let field = |id| fields.iter().find(|(tag, _)| *tag == id).map(|(_, v)| *v);
        let Some(code) = field(2).and_then(|v| std::str::from_utf8(v).ok()) else {
            continue;
        };
        let Some(name) = battle_title(code) else {
            continue;
        };
        let Some(settings) = field(3).and_then(proto_fields) else {
            continue;
        };
        let Some(location) = settings
            .iter()
            .find(|(tag, _)| *tag == 1)
            .and_then(|(_, v)| std::str::from_utf8(v).ok())
        else {
            continue;
        };
        if !Path::new(location).is_dir() {
            continue;
        }
        games.push(InstalledGame {
            name: name.into(),
            path: location.into(),
            store: "Battle.net".into(),
            launch_uri: Some(format!("battle://launch/{code}")),
        });
    }
}

pub fn launch_battle(code: &str) -> Result<(), String> {
    if battle_title(code).is_none() {
        return Err("Produit Battle.net inconnu".into());
    }
    let client = ["ProgramFiles(x86)", "ProgramFiles"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|dir| PathBuf::from(dir).join("Battle.net/Battle.net.exe"))
        .find(|path| path.is_file())
        .ok_or("Client Battle.net introuvable dans les dossiers habituels")?;
    std::process::Command::new(client)
        .arg(format!("--exec=launch {code}"))
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn discover_extra(games: &mut Vec<InstalledGame>) {
    registry_games(games);
    battle_games(games);
    xbox_games(games);
    amazon_games(games);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_xbox_attributes_and_entities() {
        let xml = r#"<Game><ShellVisuals DefaultDisplayName="Rock &amp; Roll"/><ExecutableList><Executable Name="Game.exe"/></ExecutableList></Game>"#;
        assert_eq!(
            xml_attribute(xml, b"ShellVisuals", b"DefaultDisplayName").as_deref(),
            Some("Rock & Roll")
        );
        assert_eq!(
            xml_attribute(xml, b"Executable", b"Name").as_deref(),
            Some("Game.exe")
        );
    }

    #[test]
    fn reads_battle_product_fields() {
        let install = [
            0x12, 0x03, b'w', b'o', b'w', 0x1a, 0x05, 0x0a, 0x03, b'C', b':', b'X',
        ];
        let fields = proto_fields(&install).unwrap();
        assert_eq!(fields[0], (2, &b"wow"[..]));
        let settings = proto_fields(fields[1].1).unwrap();
        assert_eq!(settings[0], (1, &b"C:X"[..]));
        assert!(proto_fields(&[0x12, 0x10, b'x']).is_none());
    }
}
