use serde::Deserialize;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

fn title_key(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn image_extension(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
        ["jpg", "jpeg", "png", "webp"]
            .iter()
            .any(|allowed| e.eq_ignore_ascii_case(allowed))
    })
}

// Only inspect common artwork locations in the installation itself.
pub(crate) fn local_artwork(installation: &str, name: &str) -> Option<PathBuf> {
    let path = Path::new(installation);
    let root = if path.is_file() { path.parent()? } else { path };
    if !root.is_dir() {
        return None;
    }
    // Xbox installations can declare their artwork in MicrosoftGame.config.
    for folder in [root.to_path_buf(), root.join("Content")] {
        let config = folder.join("MicrosoftGame.config");
        if std::fs::metadata(&config).is_ok_and(|m| m.len() <= 1024 * 1024) {
            if let Ok(xml) = std::fs::read_to_string(config) {
                for attribute in [
                    b"Square480x480Logo".as_slice(),
                    b"StoreLogo",
                    b"Square150x150Logo",
                ] {
                    if let Some(value) =
                        crate::platforms::xml_attribute(&xml, b"ShellVisuals", attribute)
                    {
                        let relative = Path::new(&value);
                        if relative
                            .components()
                            .all(|c| matches!(c, std::path::Component::Normal(_)))
                        {
                            let image = folder.join(relative);
                            if image_extension(&image)
                                && image.is_file()
                                && std::fs::metadata(&image)
                                    .is_ok_and(|m| m.len() <= 12 * 1024 * 1024)
                            {
                                return Some(image);
                            }
                        }
                    }
                }
            }
        }
    }
    let title = title_key(name);
    let mut candidates = Vec::new();
    for folder in [
        "",
        "artwork",
        "images",
        "assets",
        "Assets",
        "Content/Assets",
        ".egstore",
    ] {
        let Ok(entries) = std::fs::read_dir(root.join(folder)) else {
            continue;
        };
        for entry in entries.flatten().take(500) {
            let path = entry.path();
            if !image_extension(&path) || !path.is_file() {
                continue;
            }
            if entry
                .metadata()
                .map_or(true, |m| m.len() > 12 * 1024 * 1024)
            {
                continue;
            }
            let stem = title_key(&path.file_stem().unwrap_or_default().to_string_lossy());
            let score = if !title.is_empty() && stem == title {
                4
            } else if [
                "cover",
                "coverart",
                "boxart",
                "poster",
                "library600x900",
                "portrait",
            ]
            .contains(&stem.as_str())
            {
                3
            } else if ["storelogo", "square44x44logo", "square150x150logo"].contains(&stem.as_str())
            {
                1
            } else {
                continue;
            };
            candidates.push((score, path));
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    candidates.into_iter().next().map(|(_, path)| path)
}

#[derive(Deserialize)]
struct SearchResult {
    items: Vec<SearchItem>,
}
#[derive(Deserialize)]
struct SearchItem {
    id: u64,
    name: String,
    #[serde(rename = "type")]
    kind: Option<String>,
}

fn exact_match(items: &[SearchItem], name: &str) -> Option<u64> {
    let key = title_key(name);
    if key.is_empty() {
        return None;
    }
    items
        .iter()
        .find(|item| item.kind.as_deref() == Some("app") && title_key(&item.name) == key)
        .map(|item| item.id)
}

pub(crate) async fn steam_title_cover(name: &str, dir: &Path) -> Option<PathBuf> {
    if name.trim().len() < 3 {
        return None;
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .ok()?;
    let mut search = reqwest::Url::parse("https://store.steampowered.com/api/storesearch/").ok()?;
    search
        .query_pairs_mut()
        .append_pair("term", name)
        .append_pair("l", "english")
        .append_pair("cc", "US");
    let result: SearchResult = client
        .get(search)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    let id = exact_match(&result.items, name)?;
    let path = dir.join(format!("steam-{id}.jpg"));
    if path.is_file() {
        return Some(path);
    }
    let url = format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{id}/library_600x900.jpg");
    let bytes = client
        .get(url)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .bytes()
        .await
        .ok()?;
    if !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return None;
    }
    std::fs::write(&path, bytes).ok()?;
    Some(path)
}

pub(crate) fn cache_local_artwork(source: &Path, dir: &Path) -> Option<PathBuf> {
    let mut hasher = DefaultHasher::new();
    source.hash(&mut hasher);
    let ext = source.extension()?.to_str()?.to_ascii_lowercase();
    let destination = dir.join(format!("local-{:016x}.{ext}", hasher.finish()));
    if !destination.is_file() {
        std::fs::copy(source, &destination).ok()?;
    }
    Some(destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_only_exact_app_titles() {
        let items = vec![
            SearchItem {
                id: 1,
                name: "Example Soundtrack".into(),
                kind: Some("app".into()),
            },
            SearchItem {
                id: 2,
                name: "Example".into(),
                kind: Some("sub".into()),
            },
            SearchItem {
                id: 3,
                name: "Example".into(),
                kind: Some("app".into()),
            },
        ];
        assert_eq!(exact_match(&items, "Example"), Some(3));
        assert_eq!(exact_match(&items, "Example 2"), None);
        assert_eq!(exact_match(&items, ""), None);
    }
}
