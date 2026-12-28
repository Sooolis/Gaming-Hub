use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current: String,
    latest: String,
    available: bool,
    release_url: String,
    download_url: Option<String>,
}

fn repository(raw: &str) -> Result<(String, String), String> {
    let url = Url::parse(raw.trim()).map_err(|_| "Adresse de dépôt invalide.")?;
    let host = url.host_str().unwrap_or_default();
    if url.scheme() != "https"
        || !matches!(host, "github.com" | "gitlab.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Utilise une adresse HTTPS GitHub ou GitLab publique.".into());
    }
    let path = url
        .path()
        .trim_matches('/')
        .trim_end_matches(".git")
        .to_owned();
    let parts: Vec<_> = path.split('/').collect();
    if parts.len() < 2
        || (host == "github.com" && parts.len() != 2)
        || parts.iter().any(|part| {
            part.is_empty()
                || !part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        })
    {
        return Err("Adresse de dépôt invalide.".into());
    }
    Ok((host.to_owned(), path))
}

fn version(value: &str) -> Result<semver::Version, String> {
    semver::Version::parse(value.trim().trim_start_matches('v'))
        .map_err(|_| "La version publiée doit suivre le format v0.2.0.".into())
}

#[tauri::command]
pub fn default_update_repository() -> String {
    include_str!("../update-repository.txt").trim().into()
}

#[tauri::command]
pub fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
pub async fn check_app_update(repository_url: String) -> Result<UpdateInfo, String> {
    let (host, path) = repository(&repository_url)?;
    let endpoint = if host == "github.com" {
        format!("https://api.github.com/repos/{path}/releases/latest")
    } else {
        format!(
            "https://gitlab.com/api/v4/projects/{}/releases/permalink/latest",
            path.replace('/', "%2F")
        )
    };
    let client = reqwest::Client::builder()
        .user_agent("Gaming-Hub")
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(endpoint)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err("Dépôt public ou version publiée introuvable.".into());
    }
    let data: Value = response
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let tag = data
        .get("tag_name")
        .and_then(Value::as_str)
        .ok_or("Version publiée introuvable.")?;
    let latest = version(tag)?;
    let current = version(env!("CARGO_PKG_VERSION"))?;
    let release_url = if host == "github.com" {
        let url = data
            .get("html_url")
            .and_then(Value::as_str)
            .ok_or("Lien de version introuvable.")?;
        if !url
            .to_lowercase()
            .starts_with(&format!("https://github.com/{path}/releases/").to_lowercase())
        {
            return Err("Lien de version inattendu.".into());
        }
        url.to_owned()
    } else {
        let mut url = Url::parse(&format!("https://gitlab.com/{path}/-/releases/"))
            .map_err(|e| e.to_string())?;
        url.path_segments_mut()
            .map_err(|_| "Lien invalide")?
            .pop_if_empty()
            .push(tag);
        url.to_string()
    };
    let download_url = if host == "github.com" {
        data.get("assets")
            .and_then(Value::as_array)
            .and_then(|assets| {
                assets.iter().find_map(|asset| {
                    let name = asset.get("name")?.as_str()?.to_lowercase();
                    let url = asset.get("browser_download_url")?.as_str()?;
                    if name.ends_with("setup.exe")
                        && name.contains("x64")
                        && url.to_lowercase().starts_with(
                            &format!("https://github.com/{path}/releases/download/").to_lowercase(),
                        )
                    {
                        Some(url.to_owned())
                    } else {
                        None
                    }
                })
            })
    } else {
        None
    };
    Ok(UpdateInfo {
        current: current.to_string(),
        latest: latest.to_string(),
        available: latest > current,
        release_url,
        download_url,
    })
}

#[tauri::command]
pub async fn open_app_update(app: AppHandle, repository_url: String) -> Result<(), String> {
    let update = check_app_update(repository_url).await?;
    if !update.available {
        return Err("Aucune version plus récente disponible.".into());
    }
    app.opener()
        .open_url(
            update.download_url.unwrap_or(update.release_url),
            None::<&str>,
        )
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compares_releases_and_parses_repositories() {
        assert!(version("v0.3.0").unwrap() > version("0.2.0").unwrap());
        assert_eq!(
            repository("https://github.com/user/project.git").unwrap().1,
            "user/project"
        );
        assert_eq!(
            repository("https://gitlab.com/group/sub/project")
                .unwrap()
                .1,
            "group/sub/project"
        );
        assert!(repository("https://example.com/user/project").is_err());
    }
}
