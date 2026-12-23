//! Updates: PiLight checks the latest release on its public website repo, and installs it on the
//! user's say-so: the Mac app is swapped for the one in the release's DMG and restarted; on Windows the
//! release's setup program runs. On Linux it says one is out and the release page has the packages.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

type R<T> = Result<T, String>;

/// The public repo with the website and the release files (until 2026-12-15 the private code repo, with a token).
const REPO: &str = "stevemakeseverything/PiLight-site";

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(60)).build()
}

fn github(url: &str, accept: &str) -> R<ureq::Response> {
    agent()
        .get(url)
        .set("Accept", accept)
        .set("User-Agent", "PiLight-updater")
        .set("X-GitHub-Api-Version", "2022-11-28")
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(403 | 429, _) => "GitHub is limiting requests from this network right now. Try again in an hour.".to_string(),
            ureq::Error::Status(404, _) => "GitHub found no PiLight release.".to_string(),
            ureq::Error::Status(c, _) => format!("GitHub answered {c}."),
            e => format!("Couldn't reach GitHub: {e}"),
        })
}

/// "v0.5.0" / "0.5.0" → (0, 5, 0)
fn semver(v: &str) -> (u64, u64, u64) {
    let mut n = v.trim().trim_start_matches('v').split(|c: char| c == '.' || c == '-').map(|p| p.parse().unwrap_or(0));
    (n.next().unwrap_or(0), n.next().unwrap_or(0), n.next().unwrap_or(0))
}

/// This system's installer in a release's assets.
fn pick_asset(assets: &[Value]) -> Option<&Value> {
    assets.iter().find(|a| {
        let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
        if cfg!(target_os = "macos") {
            n.ends_with(".dmg")
        } else if cfg!(windows) {
            n.ends_with("-setup.exe") || n.ends_with(".msi")
        } else {
            false
        }
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current: String,
    latest: String,
    newer: bool,
    notes: String,
    page: String,
    /// the installer for this system, if the release has one
    asset_id: Option<u64>,
    asset_name: Option<String>,
    asset_size: u64,
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> R<UpdateInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let rel: Value = github(&format!("https://api.github.com/repos/{REPO}/releases/latest"), "application/vnd.github+json")?
            .into_json()
            .map_err(|e| format!("Couldn't read GitHub's answer: {e}"))?;
        #[allow(unused_mut)]
        let mut current = app.package_info().version.to_string();
        // debug builds can pretend to be older, to try the install: PILIGHT_UPDATE_AS=0.4.0
        #[cfg(debug_assertions)]
        if let Ok(v) = std::env::var("PILIGHT_UPDATE_AS") {
            current = v;
        }
        let latest = rel["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
        let asset = rel["assets"].as_array().and_then(|a| pick_asset(a));
        Ok(UpdateInfo {
            newer: !latest.is_empty() && semver(&latest) > semver(&current),
            current,
            latest,
            notes: rel["body"].as_str().unwrap_or("").to_string(),
            page: rel["html_url"].as_str().unwrap_or("").to_string(),
            asset_id: asset.and_then(|a| a["id"].as_u64()),
            asset_name: asset.and_then(|a| a["name"].as_str()).map(String::from),
            asset_size: asset.and_then(|a| a["size"].as_u64()).unwrap_or(0),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Left in the app-data folder when the Mac app couldn't be replaced (holds where the new version is open).
const FAILED_MARKER: &str = "update-failed";

/// After a restart: did the last update fail to replace the app? Returns the folder the new version is open
/// in (empty if that's gone), once: the note is removed.
#[tauri::command]
pub fn update_failed(app: AppHandle) -> Option<String> {
    let f = app.path().app_data_dir().ok()?.join(FAILED_MARKER);
    let s = std::fs::read_to_string(&f).ok()?;
    let _ = std::fs::remove_file(&f);
    let mnt = s.trim().to_string();
    Some(if std::path::Path::new(&mnt).exists() { mnt } else { String::new() })
}

#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: u64,
}

/// Download the release's installer and hand over to it; PiLight quits once it's under way.
#[tauri::command]
pub async fn update_install(app: AppHandle, asset_id: u64, name: String) -> R<()> {
    if crate::store_app::packaged() {
        return Err("The Microsoft Store updates this PiLight.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        // only a plain file name from GitHub's list (no paths)
        let name: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).collect();
        if name.is_empty() {
            return Err("The release's installer has no usable name.".into());
        }
        let dir = std::env::temp_dir().join(format!("pilight-update-{}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = dir.join(&name);
        // GitHub answers with a redirect to its file store
        let res = github(&format!("https://api.github.com/repos/{REPO}/releases/assets/{asset_id}"), "application/octet-stream")?;
        let total: u64 = res.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0);
        let mut rd = res.into_reader();
        let mut out = std::fs::File::create(&file).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 256 * 1024];
        let (mut done, mut last) = (0u64, 0u64);
        loop {
            let n = rd.read(&mut buf).map_err(|e| format!("The download stopped: {e}"))?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            done += n as u64;
            if done - last > 512 * 1024 {
                last = done;
                let _ = app.emit("update-progress", Progress { done, total });
            }
        }
        drop(out);
        if total > 0 && done != total {
            return Err(format!("The download was cut short ({done} of {total} bytes)."));
        }
        let _ = app.emit("update-progress", Progress { done, total: total.max(done) });
        hand_over(&app, &file)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
fn hand_over(app: &AppHandle, dmg: &std::path::Path) -> R<()> {
    use std::process::Command;
    // the running app: …/PiLight.app/Contents/MacOS/pilight
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let bundle = exe.ancestors().nth(3).map(PathBuf::from).filter(|b| b.extension().is_some_and(|e| e == "app"));
    let bundle = bundle.ok_or("Only an installed PiLight.app can update itself.")?;
    // open the DMG now, so a bad download is reported here rather than after PiLight has quit
    let mnt = dmg.with_extension("mnt");
    let ok = Command::new("hdiutil")
        .args(["attach", "-nobrowse", "-noautoopen", "-mountpoint"])
        .arg(&mnt)
        .arg(dmg)
        .output()
        .map_err(|e| e.to_string())?;
    if !ok.status.success() {
        return Err(format!("Couldn't open the downloaded disk image: {}", String::from_utf8_lossy(&ok.stderr).trim()));
    }
    let new_app = std::fs::read_dir(&mnt)
        .ok()
        .and_then(|d| d.flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|e| e == "app")));
    let Some(new_app) = new_app else {
        let _ = Command::new("hdiutil").args(["detach", "-quiet"]).arg(&mnt).status();
        return Err("The disk image has no PiLight.app in it.".into());
    };
    // once PiLight has quit: swap the app (putting the old one back if that fails), close the image, restart.
    // Every step goes to update.log. If macOS won't let the app be replaced (seen 2026-12-04: 0.6.0 came back
    // with no message; PiLight isn't signed, so macOS's App Management may count the new copy as another app),
    // the new version stays open in a Finder window and PiLight says, when it reopens, to drag it to Applications.
    let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let _ = std::fs::create_dir_all(&data);
    let log = data.join("update.log");
    let failed = data.join(FAILED_MARKER);
    let _ = std::fs::remove_file(&failed);
    let script = r#"
pid="$1"; new="$2"; app="$3"; mnt="$4"; dl="$5"; log="$6"; failed="$7"
exec >>"$log" 2>&1
echo "== $(date) replacing $app with $new"
while kill -0 "$pid" 2>/dev/null; do sleep 0.3; done
rm -rf "$app.old"
ok=""
if mv "$app" "$app.old"; then
  if ditto "$new" "$app"; then
    rm -rf "$app.old"; ok=1
  else
    echo "couldn't copy the new version in; putting the old one back"
    rm -rf "$app"; mv "$app.old" "$app"
  fi
else
  echo "couldn't move the old version aside"
fi
if [ -n "$ok" ]; then
  hdiutil detach -quiet "$mnt"
  rm -rf "$dl"
  xattr -dr com.apple.quarantine "$app" 2>/dev/null
  echo "done: $(defaults read "$app/Contents/Info.plist" CFBundleShortVersionString 2>/dev/null)"
else
  printf '%s\n' "$mnt" > "$failed"
  open "$mnt"
fi
open "$app"
"#;
    Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("pilight-update")
        .arg(std::process::id().to_string())
        .arg(&new_app)
        .arg(&bundle)
        .arg(&mnt)
        // the download's own folder (pilight-update-<pid> in the temp folder)
        .arg(dmg.parent().unwrap_or(&mnt))
        .arg(&log)
        .arg(&failed)
        .spawn()
        .map_err(|e| format!("Couldn't start the update: {e}"))?;
    app.exit(0);
    Ok(())
}

#[cfg(windows)]
fn hand_over(app: &AppHandle, setup: &std::path::Path) -> R<()> {
    // the installer replaces PiLight and offers to start it again when it's done
    std::process::Command::new(setup).spawn().map_err(|e| format!("Couldn't start the installer: {e}"))?;
    app.exit(0);
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn hand_over(_app: &AppHandle, _file: &std::path::Path) -> R<()> {
    Err("PiLight can't install updates on Linux yet.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare() {
        assert!(semver("v0.10.0") > semver("0.9.9"));
        assert!(semver("0.5.1") > semver("v0.5.0"));
        assert_eq!(semver("v1.2.3-beta"), (1, 2, 3));
    }
}
