// Offline Mac test, no application, live defaults, audio playback or notifications.
// clang -fobjc-arc -framework AppKit -framework AVFoundation -framework UserNotifications -framework UniformTypeIdentifiers tests/notificationSounds.m -o "$TMPDIR/tm-audio-tests" && "$TMPDIR/tm-audio-tests"
#import "../src-tauri/src/notification_sounds.m"
#import "../src-tauri/src/notifications.m"
#include <assert.h>

@interface TestDefaults : NSUserDefaults
@property(nonatomic, copy) NSDictionary *setting;
@end
@implementation TestDefaults
- (NSDictionary *)dictionaryForKey:(NSString *)key { return self.setting; }
- (void)setObject:(id)value forKey:(NSString *)key { self.setting = value; }
- (void)removeObjectForKey:(NSString *)key { self.setting = nil; }
@end

// Intercept both native calls locally. Never register a notification center.
@interface TestCenter : NSObject
@property(nonatomic) UNAuthorizationStatus authorizationStatus;
@property(nonatomic) UNNotificationSetting soundSetting;
@property(nonatomic, strong) UNNotificationRequest *request;
@end
@implementation TestCenter
- (void)addNotificationRequest:(UNNotificationRequest *)request withCompletionHandler:(void (^)(NSError *))done {
    self.request = request;
    done(nil);
}
- (void)getNotificationSettingsWithCompletionHandler:(void (^)(UNNotificationSettings *))done {
    done((id)self);
}
@end

static void checkPlayback(NSURL *source, NSURL *dir) {
    TestCenter *mock = [TestCenter new];
    mock.authorizationStatus = UNAuthorizationStatusAuthorized;
    mock.soundSetting = UNNotificationSettingEnabled;
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = @"Offline";
    NSURL *resources = source.URLByDeletingLastPathComponent;
    NSString *file = selectedSound(@{@"file":presetFile(@"Chime")}, dir, presetFile(@"Bell"));
    NSURL *choice = soundURL(file, dir, resources);
    assert([choice.path isEqual:source.path]);
    NSSound *preview = loadSound(source);
    __block int plays = 0;
    void (^record)(NSURL *) = ^(NSURL *url) {
        assert([url.path isEqual:source.path]);
        assert([[NSData dataWithContentsOfURL:url] isEqual:[NSData dataWithContentsOfURL:source]]);
        assert(preview.duration > 0 && preview.duration == loadSound(url).duration);
        ++plays;
    };
    submitNotification((id)mock, content, presetFile(@"Bell"), choice, record);
    assert(mock.request && !mock.request.content.sound && plays == 1);
    mock.soundSetting = UNNotificationSettingDisabled;
    submitNotification((id)mock, content, presetFile(@"Chime"), choice, record);
    assert(!mock.request.content.sound && plays == 1);
    mock.soundSetting = UNNotificationSettingEnabled;
    mock.authorizationStatus = UNAuthorizationStatusDenied;
    submitNotification((id)mock, content, presetFile(@"Chime"), choice, record);
    assert(plays == 1);
    mock.authorizationStatus = UNAuthorizationStatusAuthorized;
    submitNotification((id)mock, content, presetFile(@"Bell"), nil, record);
    assert(mock.request.content.sound && plays == 1);
}

int main(void) {
    @autoreleasepool {
        NSFileManager *fs = NSFileManager.defaultManager;
        NSURL *dir = [fs.temporaryDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
        NSURL *source = [NSURL fileURLWithPath:@"public/alert-sounds/TradeMirror-chime.wav"];
        checkPlayback(source, dir);
        TestDefaults *prefs = [TestDefaults new];
        NSString *bell = presetFile(@"Bell");
        NSString *chime = presetFile(@"Chime");
        assert([selectedSound(nil, dir, bell) isEqual:bell]);
        assert(saveSound(prefs, dir, bell, @"Bell", nil));
        assert([selectedSound(prefs.setting, dir, chime) isEqual:bell]);
        NSData *wav = notificationWav(source);
        assert(wav.length > 44 && !memcmp(wav.bytes, "RIFF", 4));
        assert(saveSound(prefs, dir, nil, @"Chosen audio", wav));
        NSString *file = selectedSound(prefs.setting, dir, bell);
        NSURL *copy = managedCopy(dir, file);
        assert(copy && [[NSData dataWithContentsOfURL:copy] isEqual:wav]);
        assert([soundURL(file, dir, source.URLByDeletingLastPathComponent) isEqual:copy]);
        assert([selectedSound(prefs.setting, dir, chime) isEqual:file]);
        assert(!managedCopy(dir, @"../other.wav"));
        assert(!managedCopy(dir, @"TradeMirror-Alert-../other.wav"));
        assert(!managedCopy(dir, @"TradeMirror-Alert-other.wav"));
        assert(!saveSound(prefs, copy, nil, @"Bad destination", wav));
        assert([selectedSound(prefs.setting, dir, chime) isEqual:file]);
        assert([fs removeItemAtURL:copy error:nil]);
        assert([selectedSound(prefs.setting, dir, bell) isEqual:bell]);
        assert(saveSound(prefs, dir, nil, @"Chosen audio", wav));
        copy = managedCopy(dir, prefs.setting[@"file"]);
        assert(saveSound(prefs, dir, nil, @"Use each alert’s sound", nil));
        assert(!prefs.setting && ![copy checkResourceIsReachableAndReturnError:nil]);
        assert([source checkResourceIsReachableAndReturnError:nil]);
        assert(!notificationWav([NSURL fileURLWithPath:@"package.json"]));

        NSURL *longFile = [dir URLByAppendingPathComponent:@"long.wav"];
        @autoreleasepool {
            AVAudioFormat *format = [[AVAudioFormat alloc] initStandardFormatWithSampleRate:8000 channels:1];
            AVAudioPCMBuffer *silence = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:240000];
            silence.frameLength = 240000;
            memset(silence.floatChannelData[0], 0, 240000 * sizeof(float));
            AVAudioFile *out = [[AVAudioFile alloc] initForWriting:longFile settings:format.settings error:nil];
            assert([out writeFromBuffer:silence error:nil]);
        }
        assert(!notificationWav(longFile));
        assert([fs removeItemAtURL:dir error:nil]);
        puts("Mac sound routing, permission, import, preference, fallback, duration and cleanup checks passed.");
    }
}
