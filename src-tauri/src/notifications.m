#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#import "notification_sounds.h"

// Use TradeMirror's own notification identity, including while it is frontmost.
API_AVAILABLE(macos(10.14))
@interface TMAlertDelegate : NSObject <UNUserNotificationCenterDelegate>
@end

@implementation TMAlertDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
   openSettingsForNotification:(UNNotification *)notification {
    tm_show_sound_settings();
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completion {
    UNNotificationPresentationOptions sound = notification.request.content.sound
        ? UNNotificationPresentationOptionSound : 0;
    if (@available(macOS 11.0, *)) {
        completion(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | sound);
    }
#if __MAC_OS_X_VERSION_MIN_REQUIRED < 110000
    else {
        completion(UNNotificationPresentationOptionAlert | sound);
    }
#endif
}
@end

static UNUserNotificationCenter *center API_AVAILABLE(macos(10.14));
static TMAlertDelegate *delegate API_AVAILABLE(macos(10.14));

static UNAuthorizationOptions notificationOptions(void) API_AVAILABLE(macos(10.14)) {
    return UNAuthorizationOptionAlert | UNAuthorizationOptionSound |
           UNAuthorizationOptionProvidesAppNotificationSettings;
}

void tm_setup_notifications(void) {
    // Unbundled development tools have no application identity.
    if (![NSBundle.mainBundle.bundleIdentifier isEqualToString:@"com.geoff.trademirror"]) return;
    if (@available(macOS 10.14, *)) {
        delegate = [TMAlertDelegate new];
        center = UNUserNotificationCenter.currentNotificationCenter;
        center.delegate = delegate;
        // Advertise the settings shortcut to existing, fully authorized installs.
        // Never prompt on startup or upgrade provisional access automatically.
        [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            if (settings.authorizationStatus == UNAuthorizationStatusAuthorized &&
                !settings.providesAppNotificationSettings) {
                [center requestAuthorizationWithOptions:notificationOptions()
                    completionHandler:^(BOOL granted, NSError *error) {
                        if (!granted && error) NSLog(@"TradeMirror settings shortcut unavailable (%ld)", (long)error.code);
                    }];
            }
        }];
    }
}

// Called on a blocking worker, never on the UI thread. Only an explicit user
// action requests authorization. Checking the current setting is silent.
int tm_notification_access(bool request) {
    if (@available(macOS 10.14, *)) @autoreleasepool {
        if (!center) return -1;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block int result = -1;
        if (request) {
            [center requestAuthorizationWithOptions:notificationOptions()
                completionHandler:^(BOOL granted, NSError *error) {
                    result = error ? -1 : (granted ? 2 : 1);
                    dispatch_semaphore_signal(done);
                }];
        } else {
            [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                switch (settings.authorizationStatus) {
                    case UNAuthorizationStatusNotDetermined: result = 0; break;
                    case UNAuthorizationStatusDenied: result = 1; break;
                    case UNAuthorizationStatusAuthorized:
                    case UNAuthorizationStatusProvisional: result = 2; break;
                    default: result = -1; break;
                }
                dispatch_semaphore_signal(done);
            }];
        }
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (request ? 120 : 5) * NSEC_PER_SEC))) return -1;
        return result;
    }
    return -1;
}

// A saved Mac override uses Preview's player. Keep a single audio source
// and honor the app's notification permission and sound switch at delivery.
static void submitNotification(UNUserNotificationCenter *target, UNMutableNotificationContent *content,
                               NSString *perAlert, NSURL *override, void (^play)(NSURL *)) API_AVAILABLE(macos(10.14)) {
    content.sound = override ? nil : [UNNotificationSound soundNamed:perAlert];
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:NSUUID.UUID.UUIDString
        content:content trigger:nil];
    __weak UNUserNotificationCenter *weakTarget = target;
    [target addNotificationRequest:request withCompletionHandler:^(NSError *error) {
        if (error) {
            NSLog(@"TradeMirror notification unavailable (%ld)", (long)error.code);
            return;
        }
        if (!override) return;
        [weakTarget getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            if (settings.authorizationStatus == UNAuthorizationStatusAuthorized &&
                settings.soundSetting == UNNotificationSettingEnabled) play(override);
        }];
    }];
}

void tm_post_notification(const char *title, const char *body, const char *soundFile) {
    if (@available(macOS 10.14, *)) @autoreleasepool {
        if (!center) return;
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.title = [NSString stringWithUTF8String:title];
        content.body = [NSString stringWithUTF8String:body];
        submitNotification(center, content, [NSString stringWithUTF8String:soundFile],
                           tm_selected_sound_url(), ^(NSURL *url) { tm_play_selected_sound(url); });
    }
}
