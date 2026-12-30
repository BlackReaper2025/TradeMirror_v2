// Native notifications belong to the installed app. The evaluator sends one
// event per opted-in trigger, independent of which page is currently visible.
#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CString};
    use std::io::{BufRead, BufReader};
    use std::process::ChildStdout;

    extern "C" {
        fn tm_setup_notifications();
        fn tm_show_sound_settings();
        fn tm_notification_access(request: bool) -> i32;
        fn tm_post_notification(
            title: *const c_char,
            body: *const c_char,
            sound_file: *const c_char,
        );
    }

    pub fn setup() {
        // SAFETY: Tauri calls setup once on the app's main thread.
        unsafe { tm_setup_notifications() }
    }

    pub fn show_sound_settings() {
        // SAFETY: The native sheet is dispatched to the main queue.
        unsafe { tm_show_sound_settings() }
    }

    pub fn access(request: bool) -> &'static str {
        // SAFETY: The native function waits for the callback on a worker thread.
        match unsafe { tm_notification_access(request) } {
            0 => "prompt",
            1 => "denied",
            2 => "allowed",
            _ => "unavailable",
        }
    }

    fn sound_file(sound: Option<&str>) -> &'static std::ffi::CStr {
        match sound {
            Some("beep") => c"TradeMirror-beep.wav",
            Some("bell") => c"TradeMirror-bell.wav",
            Some("pulse") => c"TradeMirror-pulse.wav",
            _ => c"TradeMirror-chime.wav",
        }
    }

    pub fn post(title: &str, body: &str, sound: Option<&str>) {
        if let (Ok(title), Ok(body)) = (CString::new(title), CString::new(body)) {
            // SAFETY: The native function copies the strings before returning.
            unsafe {
                tm_post_notification(title.as_ptr(), body.as_ptr(), sound_file(sound).as_ptr())
            }
        }
    }

    #[derive(serde::Deserialize)]
    struct Event {
        title: String,
        body: String,
        sound: Option<String>,
    }

    #[test]
    fn notification_sounds_are_bundled_and_unknown_ones_use_the_chime() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        for id in ["chime", "beep", "bell", "pulse"] {
            let file = sound_file(Some(id)).to_str().unwrap();
            assert_eq!(file, format!("TradeMirror-{id}.wav"));
            let source = format!("../public/alert-sounds/{file}");
            assert_eq!(config["bundle"]["resources"][&source], file);
            let bytes =
                std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(source))
                    .unwrap();
            assert!(bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WAVE");
        }
        assert_eq!(sound_file(None), sound_file(Some("chime")));
        assert_eq!(sound_file(Some("unknown")), sound_file(None));
    }

    pub fn listen(stream: ChildStdout) {
        std::thread::spawn(move || {
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                if let Ok(event) = serde_json::from_str::<Event>(&line) {
                    post(&event.title, &event.body, event.sound.as_deref());
                }
            }
        });
    }
}

#[cfg(target_os = "macos")]
pub use mac::{listen, post, setup};

#[tauri::command]
pub async fn mac_notification_access(request: bool) -> &'static str {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || mac::access(request))
            .await
            .unwrap_or("unavailable")
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request;
        "unsupported"
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn open_alert_sound_settings() {
    mac::show_sound_settings();
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn open_notification_settings() -> Result<(), String> {
    let status = std::process::Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=com.geoff.trademirror")
        .status().map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("Could not open Notifications".into())
    }
}
