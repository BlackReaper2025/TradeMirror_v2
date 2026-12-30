//! Machine-local layout selection. This module never touches application data.
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum DeviceId {
    #[serde(rename = "DESKTOP")]
    Desktop,
    #[serde(rename = "MACBOOK")]
    Macbook,
}

impl DeviceId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Desktop => "DESKTOP",
            Self::Macbook => "MACBOOK",
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub struct DeviceProfile {
    pub device: DeviceId,
    pub source: &'static str,
}

#[derive(Deserialize)]
struct LocalConfig {
    device: DeviceId,
}

fn default_device(os: &str) -> DeviceId {
    if os == "macos" {
        DeviceId::Macbook
    } else {
        DeviceId::Desktop
    }
}

fn resolve(os: &str, config: io::Result<String>) -> DeviceProfile {
    let fallback = default_device(os);
    match config {
        Ok(raw) => match serde_json::from_str::<LocalConfig>(raw.trim_start_matches('\u{feff}')) {
            Ok(config) => DeviceProfile {
                device: config.device,
                source: "override",
            },
            Err(_) => DeviceProfile {
                device: fallback,
                source: "invalid-override",
            },
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => DeviceProfile {
            device: fallback,
            source: "os-default",
        },
        Err(_) => DeviceProfile {
            device: fallback,
            source: "unreadable-override",
        },
    }
}

pub fn load(home: Option<&Path>) -> DeviceProfile {
    let config = match home {
        Some(home) => fs::read_to_string(home.join(".trademirror").join("device.json")),
        None => Err(io::Error::new(io::ErrorKind::NotFound, "home unavailable")),
    };
    resolve(std::env::consts::OS, config)
}

#[tauri::command]
pub fn get_device_profile(profile: tauri::State<'_, DeviceProfile>) -> DeviceProfile {
    *profile.inner()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn missing() -> io::Result<String> {
        Err(io::ErrorKind::NotFound.into())
    }

    #[test]
    fn os_defaults_are_stable() {
        assert_eq!(resolve("windows", missing()).device, DeviceId::Desktop);
        assert_eq!(resolve("macos", missing()).device, DeviceId::Macbook);
        assert_eq!(resolve("linux", missing()).device, DeviceId::Desktop);
    }

    #[test]
    fn overrides_win_on_either_os() {
        for (os, raw, expected) in [
            ("windows", r#"{"device":"MACBOOK"}"#, DeviceId::Macbook),
            ("macos", r#"{"device":"DESKTOP"}"#, DeviceId::Desktop),
        ] {
            let profile = resolve(os, Ok(raw.to_owned()));
            assert_eq!(profile.device, expected);
            assert_eq!(profile.source, "override");
            assert_eq!(
                serde_json::to_value(profile).unwrap()["device"],
                expected.as_str()
            );
        }
    }

    #[test]
    fn invalid_or_unreadable_override_falls_back_without_exposing_contents() {
        for raw in [
            "{}",
            "{",
            r#"{"device":"macbook"}"#,
            r#"{"device":"OTHER"}"#,
        ] {
            assert_eq!(
                resolve("macos", Ok(raw.to_owned())),
                DeviceProfile {
                    device: DeviceId::Macbook,
                    source: "invalid-override",
                }
            );
        }
        assert_eq!(
            resolve("windows", Err(io::ErrorKind::PermissionDenied.into())).source,
            "unreadable-override"
        );
    }

    #[test]
    fn reads_the_persistent_override_from_an_isolated_home() {
        let home = std::env::temp_dir().join(format!(
            "tm-device-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let config_dir = home.join(".trademirror");
        let config_file = config_dir.join("device.json");
        fs::create_dir_all(&config_dir).unwrap();
        // A UTF-8 BOM is accepted for configuration saved by Windows editors.
        fs::write(&config_file, "\u{feff}{\"device\":\"MACBOOK\"}").unwrap();
        let profile = load(Some(&home));
        fs::remove_file(&config_file).unwrap();
        fs::remove_dir(&config_dir).unwrap();
        fs::remove_dir(&home).unwrap();
        assert_eq!(
            profile,
            DeviceProfile {
                device: DeviceId::Macbook,
                source: "override"
            }
        );
    }
}
