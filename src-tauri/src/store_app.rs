//! The Microsoft Store version on Windows: the same program inside a package that Windows installs and updates.
//! There PiLight leaves updating to the Store, and its own folder changes with every version.

/// Is this PiLight running from its Store package?
#[cfg(windows)]
pub fn packaged() -> bool {
    use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
    const NO_PACKAGE: u32 = 15700; // APPMODEL_ERROR_NO_PACKAGE
    let mut len = 0u32;
    // asked without a buffer: a packaged app gets "too small" and the length
    (unsafe { GetCurrentPackageFullName(&mut len, std::ptr::null_mut()) }) != NO_PACKAGE && len > 0
}
#[cfg(not(windows))]
pub fn packaged() -> bool {
    false
}

/// This program as another app should start it. In a Store package that's the name Windows keeps for it
/// (the execution alias in `windows-store/AppxManifest.xml`), which stays the same after an update.
pub fn program() -> String {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    match std::env::var("LOCALAPPDATA") {
        Ok(local) if packaged() => alias(&local),
        _ => exe,
    }
}

fn alias(local: &str) -> String {
    format!("{}\\Microsoft\\WindowsApps\\pilight.exe", local.trim_end_matches('\\'))
}

/// For the window: the Store version has no update settings.
#[tauri::command]
pub fn store_app() -> bool {
    packaged()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plain_program_is_not_the_store_version() {
        assert!(!packaged());
        assert_eq!(program(), std::env::current_exe().unwrap().to_string_lossy());
    }

    #[test]
    fn the_store_version_is_started_by_its_alias() {
        assert_eq!(alias("C:\\Users\\a\\AppData\\Local"), "C:\\Users\\a\\AppData\\Local\\Microsoft\\WindowsApps\\pilight.exe");
        assert!(include_str!("../windows-store/AppxManifest.xml").contains("Alias=\"pilight.exe\""));
    }
}
