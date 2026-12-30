fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rerun-if-changed=src/notifications.m");
        println!("cargo:rerun-if-changed=src/notification_sounds.m");
        println!("cargo:rerun-if-changed=src/notification_sounds.h");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        // File filters use UTTypeAudio only on macOS 11 and newer.
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,UniformTypeIdentifiers");
        cc::Build::new()
            .file("src/notifications.m")
            .file("src/notification_sounds.m")
            .flag("-fobjc-arc")
            .compile("tm_notifications");
    }
    tauri_build::build()
}
