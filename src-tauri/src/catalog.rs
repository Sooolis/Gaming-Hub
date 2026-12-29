use serde::Deserialize;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Deserialize)]
struct Entry {
    name: String,
    file: String,
}

const IMAGES: &[(&str, &[u8])] = &[
    ("co7n02.jpg", include_bytes!("../catalog/covers/co7n02.jpg")),
    ("coe0y2.jpg", include_bytes!("../catalog/covers/coe0y2.jpg")),
    ("cod5so.jpg", include_bytes!("../catalog/covers/cod5so.jpg")),
    ("co1p78.jpg", include_bytes!("../catalog/covers/co1p78.jpg")),
    ("coc99o.jpg", include_bytes!("../catalog/covers/coc99o.jpg")),
    ("cocsmb.jpg", include_bytes!("../catalog/covers/cocsmb.jpg")),
    ("co5ztm.jpg", include_bytes!("../catalog/covers/co5ztm.jpg")),
    ("co2i7y.jpg", include_bytes!("../catalog/covers/co2i7y.jpg")),
];

fn key(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn cover_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("covers");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[tauri::command]
pub async fn default_cover(
    app: AppHandle,
    names: Vec<String>,
    launch_uri: Option<String>,
    installation: Option<String>,
) -> Result<Option<String>, String> {
    if let (Some(installation), Some(name)) = (installation.as_deref(), names.first()) {
        let installation = installation.to_owned();
        let name = name.clone();
        let local = tauri::async_runtime::spawn_blocking(move ||
            crate::artwork::local_artwork(&installation, &name)
        ).await.map_err(|e| e.to_string())?;
        if let Some(local) = local {
            if let Some(path) = crate::artwork::cache_local_artwork(&local, &cover_dir(&app)?) {
                return Ok(Some(path.to_string_lossy().into_owned()));
            }
        }
    }
    let entries: Vec<Entry> =
        serde_json::from_str(include_str!("../catalog/catalog.json")).map_err(|e| e.to_string())?;
    for name in &names {
        if let Some(entry) = entries.iter().find(|entry| key(&entry.name) == key(name)) {
            if let Some((file, bytes)) = IMAGES.iter().find(|(file, _)| *file == entry.file) {
                let path = cover_dir(&app)?.join(format!("catalog-{file}"));
                if !path.exists() {
                    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
                }
                return Ok(Some(path.to_string_lossy().into_owned()));
            }
        }
    }
    let id = launch_uri
        .as_deref()
        .and_then(|uri| uri.strip_prefix("steam://rungameid/"));
    let Some(id) = id else {
        let dir = cover_dir(&app)?;
        for name in &names {
            if let Some(path) = crate::artwork::steam_title_cover(name, &dir).await {
                return Ok(Some(path.to_string_lossy().into_owned()));
            }
            // The first candidate is the store's title. Avoid matching folder names online.
            break;
        }
        return Ok(None);
    };
    if id.is_empty() || id.len() > 12 || !id.chars().all(|c| c.is_ascii_digit()) {
        return Ok(None);
    }
    let path = cover_dir(&app)?.join(format!("steam-{id}.jpg"));
    if path.is_file() {
        return Ok(Some(path.to_string_lossy().into_owned()));
    }
    let url = format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{id}/library_600x900.jpg");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;
    let Ok(response) = client.get(url).send().await else {
        return Ok(None);
    };
    if !response.status().is_success() {
        return Ok(None);
    }
    let Ok(bytes) = response.bytes().await else {
        return Ok(None);
    };
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bundled_catalog_has_images() {
        let entries: Vec<Entry> =
            serde_json::from_str(include_str!("../catalog/catalog.json")).unwrap();
        assert!(!entries.is_empty());
        for entry in entries {
            assert!(
                IMAGES
                    .iter()
                    .any(|(file, bytes)| *file == entry.file && !bytes.is_empty())
            );
        }
        assert_eq!(key("Overwatch®"), key("Overwatch"));
    }
}
