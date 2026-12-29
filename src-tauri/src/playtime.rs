use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub game_id: String,
    pub started_at: u64,
    pub ended_at: u64,
    pub seconds: u64,
}

fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn read_sessions(file: &Path) -> Vec<Session> {
    std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn sessions(file: &Path) -> Vec<Session> {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    read_sessions(file)
}

static ACTIVE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static FILE_LOCK: Mutex<()> = Mutex::new(());

pub fn is_active() -> bool {
    ACTIVE
        .get()
        .is_some_and(|active| !active.lock().unwrap_or_else(|e| e.into_inner()).is_empty())
}

fn read_totals(file: &Path) -> HashMap<String, u64> {
    std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn totals(legacy: &Path, activity: &Path) -> HashMap<String, u64> {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut totals = read_totals(legacy);
    for session in read_sessions(activity) {
        *totals.entry(session.game_id).or_default() += session.seconds;
    }
    totals
}

fn add_seconds(file: &Path, id: &str, started_at: u64, seconds: u64) {
    if seconds == 0 {
        return;
    }
    let _guard = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut sessions = read_sessions(file);
    if let Some(session) = sessions
        .iter_mut()
        .find(|s| s.game_id == id && s.started_at == started_at)
    {
        session.seconds += seconds;
        session.ended_at = timestamp();
    } else {
        sessions.push(Session {
            game_id: id.into(),
            started_at,
            ended_at: timestamp(),
            seconds,
        });
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(&sessions) {
        let temporary = file.with_extension("tmp");
        if let Err(error) =
            std::fs::write(&temporary, bytes).and_then(|_| std::fs::rename(&temporary, file))
        {
            eprintln!("Impossible d’enregistrer le temps de jeu : {error}");
        }
    }
}

fn normalized(path: &str) -> String {
    path.replace('/', "\\")
        .trim_start_matches(r"\\?\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn matches_game(installation: &str, process: &str) -> bool {
    let root = normalized(installation);
    let process = normalized(process);
    if root.is_empty() || root.contains("://") {
        return false;
    }
    let filename = process.rsplit('\\').next().unwrap_or_default();
    if [
        "launcher",
        "crash",
        "unins",
        "setup",
        "redistribut",
        "updater",
        "report",
        "install",
        "bootstrap",
        "leagueclient",
        "riotclient",
        "steamwebhelper",
    ]
    .iter()
    .any(|part| filename.contains(part))
    {
        return false;
    }
    if root.ends_with(".exe") {
        process == root
    } else {
        process.starts_with(&(root + "\\"))
    }
}

#[cfg(windows)]
fn process_paths() -> Vec<String> {
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    };
    let mut paths = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return paths;
        }
        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                let process =
                    OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
                if !process.is_null() {
                    let mut buffer = vec![0u16; 32768];
                    let mut len = buffer.len() as u32;
                    if QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut len) != 0 {
                        paths.push(String::from_utf16_lossy(&buffer[..len as usize]));
                    }
                    CloseHandle(process);
                }
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
    }
    paths
}

#[cfg(not(windows))]
fn process_paths() -> Vec<String> {
    Vec::new()
}

pub fn start(file: PathBuf, id: String, installation: String, on_change: impl Fn() + Send + 'static) {
    if installation.contains("://") {
        return;
    }
    let active = ACTIVE.get_or_init(Default::default);
    if !active
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id.clone())
    {
        return;
    }
    std::thread::spawn(move || {
        let started = Instant::now();
        let mut previous: Option<Instant> = None;
        let mut missing = 0;
        let mut seen = false;
        let mut session_started = 0;
        let mut ticks_since_notice = 0;
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let running = process_paths()
                .iter()
                .any(|path| matches_game(&installation, path));
            let now = Instant::now();
            if running {
                seen = true;
                missing = 0;
                if let Some(last) = previous {
                    add_seconds(
                        &file, &id, session_started, now.duration_since(last).as_secs().min(10),
                    );
                    ticks_since_notice += 1;
                    if ticks_since_notice >= 3 {
                        on_change();
                        ticks_since_notice = 0;
                    }
                } else {
                    session_started = timestamp();
                }
                previous = Some(now);
            } else {
                previous = None;
                missing += 1;
                if (seen && missing >= 3) || (!seen && started.elapsed() > Duration::from_secs(90))
                {
                    break;
                }
            }
        }
        if seen {
            on_change();
        }
        ACTIVE
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_only_game_location() {
        assert!(matches_game(
            r"E:\Fortnite",
            r"E:\Fortnite\Game\FortniteClient.exe"
        ));
        assert!(!matches_game(r"E:\Fortnite", r"E:\FortniteOther\Game.exe"));
        assert!(!matches_game(r"E:\Fortnite", r"E:\Fortnite\Launcher.exe"));
        assert!(!matches_game("steam://rungameid/123", r"E:\Game.exe"));
    }

    #[test]
    fn saves_and_accumulates_sessions() {
        let file = std::env::temp_dir().join(format!(
            "gaming-hub-test-{}-{}.json",
            std::process::id(),
            timestamp()
        ));
        add_seconds(&file, "game", 123, 5);
        add_seconds(&file, "game", 123, 5);
        let saved = sessions(&file);
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].seconds, 10);
        let legacy = file.with_extension("legacy");
        assert_eq!(totals(&legacy, &file).get("game"), Some(&10));
        let _ = std::fs::remove_file(file);
    }
}
