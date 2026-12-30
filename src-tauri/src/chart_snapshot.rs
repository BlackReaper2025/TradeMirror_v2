//! Capture only the requested part of the app's own WebKit view.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{NSDictionary, NSError, NSPoint, NSRect, NSSize};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

// Fractional viewport coordinates keep CSS pixels independent of display scale.
fn crop(bounds: NSRect, edges: [f64; 4]) -> Option<NSRect> {
    let [left, top, right, bottom] = edges;
    if !edges.iter().all(|v| (0.0..=1.0).contains(v)) || right <= left || bottom <= top {
        return None;
    }
    let NSSize { width, height } = bounds.size;
    let size = NSSize::new((right - left) * width, (bottom - top) * height);
    if size.width < 1.0 || size.height < 1.0 {
        return None;
    }
    let origin = NSPoint::new(
        bounds.origin.x + left * width,
        bounds.origin.y + top * height,
    );
    Some(NSRect::new(origin, size))
}

fn png_url(image: &NSImage) -> Option<String> {
    let tiff = image.TIFFRepresentation()?;
    let bitmap = NSBitmapImageRep::imageRepWithData(&tiff)?;
    // SAFETY: An empty dictionary uses the encoder's default PNG properties.
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    Some(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(png.to_vec())
    ))
}

#[tauri::command]
pub async fn capture_chart_snapshot(
    window: tauri::WebviewWindow,
    edges: [f64; 4],
) -> Result<String, String> {
    let (send, mut receive) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |handle| {
            let Some(main) = MainThreadMarker::new() else {
                return;
            };
            // SAFETY: Tauri supplies its live WKWebView on the main thread. The
            // pointer is borrowed only for this call. WebKit copies the block.
            let view = unsafe { &*handle.inner().cast::<WKWebView>() };
            let Some(rect) = crop(view.bounds(), edges) else {
                return;
            };
            let complete = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                if error.is_null() {
                    // SAFETY: WebKit owns the optional image throughout this callback.
                    if let Some(url) = unsafe { image.as_ref() }.and_then(png_url) {
                        let _ = send.try_send(url);
                    }
                }
            });
            // SAFETY: The configuration is created on the main thread and restricted
            // to a non-empty rectangle inside this view.
            unsafe {
                let config = WKSnapshotConfiguration::new(main);
                config.setRect(rect);
                // Capture the existing chart even if WebKit has paused drawing
                // updates while the fullscreen window is obscured.
                config.setAfterScreenUpdates(false);
                view.takeSnapshotWithConfiguration_completionHandler(Some(&config), &complete);
            }
        })
        .map_err(|_| "Chart view unavailable")?;
    receive
        .recv()
        .await
        .ok_or_else(|| "Chart snapshot unavailable".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chart_crop_respects_viewport_and_scale() {
        let bounds = NSRect::new(NSPoint::new(0., 0.), NSSize::new(1600., 900.));
        let rect = crop(bounds, [0.25, 0.1, 0.75, 0.9]).unwrap();
        assert_eq!(rect.origin, NSPoint::new(400., 90.));
        assert_eq!(rect.size, NSSize::new(800., 720.));
        assert!(crop(bounds, [0., 0., 1., 1.]).is_some());
        assert!(crop(bounds, [0., 0., 1.01, 1.]).is_none());
        assert!(crop(bounds, [0., 0., 0., 1.]).is_none());
        assert!(crop(bounds, [0., f64::NAN, 1., 1.]).is_none());
    }
}
