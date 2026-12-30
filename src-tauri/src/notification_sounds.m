#import "notification_sounds.h"
#import <unistd.h>
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

static NSString *const soundKey = @"TradeMirrorMacAlertSound";
static const NSInteger macPresetTag = 1;
static NSString *const copyPrefix = @"TradeMirror-Alert-";

static NSURL *soundsDirectory(void) {
    NSURL *library = [NSFileManager.defaultManager URLsForDirectory:NSLibraryDirectory
                                                        inDomains:NSUserDomainMask].firstObject;
    return [library URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
}

// Only a generated file in Library/Sounds can be replaced. The selected
// original and the signed app's resources are never modified.
static NSURL *managedCopy(NSURL *directory, NSString *file) {
    if (![file hasPrefix:copyPrefix] || ![file hasSuffix:@".wav"]) return nil;
    NSString *uuid = [file.stringByDeletingPathExtension substringFromIndex:copyPrefix.length];
    if (uuid.length != 36 || ![[NSUUID alloc] initWithUUIDString:uuid]) return nil;
    return [directory URLByAppendingPathComponent:file];
}

static NSArray<NSString *> *presets(void) {
    return @[@"Chime", @"Beep", @"Bell", @"Pulse"];
}

static NSString *presetFile(NSString *name) {
    return [NSString stringWithFormat:@"TradeMirror-%@.wav", name.lowercaseString];
}

static NSString *selectedSound(NSDictionary *setting, NSURL *directory, NSString *fallback) {
    NSString *file = setting[@"file"];
    if (![file isKindOfClass:NSString.class]) return fallback;
    for (NSString *name in presets()) {
        if ([file isEqualToString:presetFile(name)]) return file;
    }
    NSURL *copy = managedCopy(directory, file);
    return copy && [copy checkResourceIsReachableAndReturnError:nil] ? file : fallback;
}

static NSURL *soundURL(NSString *file, NSURL *directory, NSURL *resources) {
    if (!file) return nil;
    return managedCopy(directory, file) ?: [resources URLByAppendingPathComponent:file];
}

NSURL *tm_selected_sound_url(void) {
    NSURL *directory = soundsDirectory();
    NSString *file = selectedSound([NSUserDefaults.standardUserDefaults dictionaryForKey:soundKey],
                                   directory, nil);
    return soundURL(file, directory, NSBundle.mainBundle.resourceURL);
}

// Both Preview and a delivered override load exactly the same audio bytes.
// In particular, never resolve a saved file as a system sound by name.
static NSSound *loadSound(NSURL *url) {
    NSData *bytes = url ? [NSData dataWithContentsOfURL:url] : nil;
    return bytes ? [[NSSound alloc] initWithData:bytes] : nil;
}

static BOOL playSound(NSSound *sound) {
    [sound stop];
    sound.currentTime = 0;
    return [sound play];
}

void tm_play_selected_sound(NSURL *url) {
    dispatch_async(dispatch_get_main_queue(), ^{
        // Keep the sound alive for asynchronous playback. Simultaneous level
        // hits still post separate banners but cannot stack the same tone.
        static NSSound *active;
        static NSURL *playing;
        if (active.isPlaying && [playing isEqual:url]) return;
        [active stop];
        playing = url;
        active = loadSound(url);
        if (!playSound(active)) NSLog(@"TradeMirror could not play the selected alert sound.");
    });
}

// Decode locally and preview the actual short PCM WAV used by UserNotifications.
// Keep the temporary selection in memory until Save, including for MP3 and AAC.
static NSData *notificationWav(NSURL *url) {
    AVAudioFile *input = [[AVAudioFile alloc] initForReading:url error:nil];
    AVAudioFormat *format = input.processingFormat;
    AVAudioFramePosition frames = input.length;
    if (!input || frames <= 0 || format.channelCount > 2 || format.sampleRate > 192000 ||
        frames >= 30 * format.sampleRate) return nil;
    AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:(AVAudioFrameCount)frames];
    if (!buffer || ![input readIntoBuffer:buffer error:nil] || !buffer.frameLength) return nil;

    NSFileManager *manager = NSFileManager.defaultManager;
    NSURL *tmp = [manager.temporaryDirectory URLByAppendingPathComponent:
                  [NSUUID.UUID.UUIDString stringByAppendingString:@".wav"]];
    NSDictionary *settings = @{ AVFormatIDKey: @(kAudioFormatLinearPCM), AVLinearPCMBitDepthKey: @16,
        AVLinearPCMIsFloatKey: @NO, AVLinearPCMIsBigEndianKey: @NO,
        AVNumberOfChannelsKey: @(format.channelCount), AVSampleRateKey: @(format.sampleRate) };
    BOOL written;
    @autoreleasepool {
        AVAudioFile *output = [[AVAudioFile alloc] initForWriting:tmp settings:settings error:nil];
        written = [output writeFromBuffer:buffer error:nil];
    } // Release and close the file before reading the finalized WAV header.
    NSData *wav = written ? [NSData dataWithContentsOfURL:tmp] : nil;
    [manager removeItemAtURL:tmp error:nil];
    return wav;
}

static BOOL saveSound(NSUserDefaults *defaults, NSURL *directory, NSString *file,
                      NSString *label, NSData *wav) {
    NSString *previous = selectedSound([defaults dictionaryForKey:soundKey], directory, nil);
    if (wav) {
        file = [NSString stringWithFormat:@"%@%@.wav", copyPrefix, NSUUID.UUID.UUIDString];
        if (![NSFileManager.defaultManager createDirectoryAtURL:directory withIntermediateDirectories:YES
                                                    attributes:nil error:nil] ||
            ![wav writeToURL:managedCopy(directory, file) options:NSDataWritingWithoutOverwriting error:nil]) return NO;
    }
    if (file) [defaults setObject:@{@"file":file, @"label":label} forKey:soundKey];
    else [defaults removeObjectForKey:soundKey];
    NSURL *old = managedCopy(directory, previous);
    if (old && ![previous isEqualToString:file]) unlink(old.fileSystemRepresentation);
    return YES;
}

@interface TMSoundPicker : NSObject
@property(nonatomic, strong) NSAlert *sheet;
@property(nonatomic, strong) NSPopUpButton *menu;
@property(nonatomic, strong) NSButton *previewButton;
@property(nonatomic, strong) NSSound *preview;
@property(nonatomic, strong) NSMenuItem *customItem;
@end

@implementation TMSoundPicker
- (void)showError:(NSString *)message {
    NSAlert *alert = [NSAlert new];
    alert.messageText = message;
    [alert beginSheetModalForWindow:self.sheet.window completionHandler:nil];
}

- (void)selectionChanged:(id)sender {
    [self.preview stop];
    NSMenuItem *item = self.menu.selectedItem;
    if (item.tag == macPresetTag && [item.representedObject isKindOfClass:NSURL.class]) {
        // A Mac preset needs its own short copy in the notification search path.
        item.representedObject = notificationWav(item.representedObject);
    }
    if ([item.representedObject isKindOfClass:NSData.class]) {
        self.preview = [[NSSound alloc] initWithData:item.representedObject];
    } else {
        NSURL *url = item.representedObject;
        if (self.menu.indexOfSelectedItem == 0) {
            url = soundURL(presetFile(@"Chime"), soundsDirectory(), NSBundle.mainBundle.resourceURL);
        }
        self.preview = loadSound(url);
    }
    self.previewButton.enabled = self.preview != nil;
    self.sheet.buttons.firstObject.enabled = self.preview != nil || self.menu.indexOfSelectedItem == 0;
}

- (void)play:(id)sender {
    if (!playSound(self.preview)) [self showError:@"Couldn’t play this sound."];
}

- (void)choose:(id)sender {
    [self.preview stop];
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.message = @"Choose a mono or stereo sound shorter than 30 seconds.";
    panel.prompt = @"Choose";
    if (@available(macOS 11.0, *)) panel.allowedContentTypes = @[UTTypeAudio];
#if __MAC_OS_X_VERSION_MIN_REQUIRED < 110000
    else panel.allowedFileTypes = @[@"public.audio"];
#endif
    [panel beginSheetModalForWindow:self.sheet.window completionHandler:^(NSModalResponse result) {
        if (result != NSModalResponseOK) return;
        NSURL *source = panel.URL;
        self.sheet.buttons.firstObject.enabled = self.menu.enabled = self.previewButton.enabled = NO;
        [sender setEnabled:NO];
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSData *wav = notificationWav(source);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!self.sheet.window.isVisible) return;
                self.menu.enabled = YES;
                [sender setEnabled:YES];
                if (wav) {
                    if (self.customItem) [self.menu.menu removeItem:self.customItem];
                    self.customItem = [self.menu.menu insertItemWithTitle:source.lastPathComponent
                                                                  action:nil keyEquivalent:@"" atIndex:1];
                    self.customItem.representedObject = wav;
                    [self.menu selectItem:self.customItem];
                } else {
                    [self showError:@"Select a readable mono or stereo audio file under 30 seconds."];
                }
                [self selectionChanged:nil];
            });
        });
    }];
}

- (void)showInWindow:(NSWindow *)window {
    self.sheet = [NSAlert new];
    self.sheet.messageText = @"Mac alert sound";
    self.sheet.informativeText = @"Choose a sound for all TradeMirror notifications on this Mac, including Test. Telegram keeps its own sound.";
    [self.sheet addButtonWithTitle:@"Save"];
    [self.sheet addButtonWithTitle:@"Cancel"];

    self.menu = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
    [self.menu setAccessibilityLabel:@"Mac alert sound"];
    self.menu.autoenablesItems = NO;
    self.menu.target = self;
    self.menu.action = @selector(selectionChanged:);
    [self.menu addItemWithTitle:@"Use each alert’s sound"];
    NSDictionary *saved = [NSUserDefaults.standardUserDefaults dictionaryForKey:soundKey];
    NSString *file = selectedSound(saved, soundsDirectory(), nil);
    NSURL *copy = managedCopy(soundsDirectory(), file);
    [self.menu.menu addItem:NSMenuItem.separatorItem];
    for (NSString *name in presets()) {
        [self.menu addItemWithTitle:name];
        self.menu.lastItem.representedObject = soundURL(presetFile(name), soundsDirectory(), NSBundle.mainBundle.resourceURL);
        if ([file isEqualToString:presetFile(name)]) [self.menu selectItem:self.menu.lastItem];
    }
    NSURL *macSounds = [NSURL fileURLWithPath:@"/System/Library/Sounds" isDirectory:YES];
    NSArray *names = [NSFileManager.defaultManager contentsOfDirectoryAtPath:macSounds.path error:nil];
    if (names.count) [self.menu.menu addItem:NSMenuItem.separatorItem];
    for (NSString *name in [names sortedArrayUsingSelector:@selector(localizedStandardCompare:)]) {
        if (![name.pathExtension.lowercaseString isEqualToString:@"aiff"]) continue;
        NSString *label = [@"Mac · " stringByAppendingString:name.stringByDeletingPathExtension];
        [self.menu addItemWithTitle:label];
        self.menu.lastItem.tag = macPresetTag;
        self.menu.lastItem.representedObject = [macSounds URLByAppendingPathComponent:name];
        if (copy && [saved[@"label"] isEqualToString:label]) {
            self.menu.lastItem.representedObject = copy;
            self.menu.lastItem.tag = 0;
            [self.menu selectItem:self.menu.lastItem];
            copy = nil;
        }
    }
    if (copy) {
        self.customItem = [self.menu.menu insertItemWithTitle:saved[@"label"] ?: @"Custom sound"
                                                      action:nil keyEquivalent:@"" atIndex:1];
        self.customItem.representedObject = copy;
        [self.menu selectItem:self.customItem];
    }
    self.previewButton = [NSButton buttonWithTitle:@"Preview" target:self action:@selector(play:)];
    NSButton *choose = [NSButton buttonWithTitle:@"Choose File…" target:self action:@selector(choose:)];
    NSStackView *buttons = [NSStackView stackViewWithViews:@[self.previewButton, choose]];
    NSStackView *stack = [NSStackView stackViewWithViews:@[self.menu, buttons]];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.spacing = 8;
    [self.menu.widthAnchor constraintEqualToConstant:270].active = YES;
    self.menu.cell.lineBreakMode = NSLineBreakByTruncatingMiddle;
    [stack setFrameSize:stack.fittingSize];
    self.sheet.accessoryView = stack;
    [self selectionChanged:nil];
    [self.sheet beginSheetModalForWindow:window completionHandler:^(NSModalResponse result) {
        [self.preview stop];
        if (result == NSAlertFirstButtonReturn) {
            id choice = self.menu.selectedItem.representedObject;
            NSData *wav = [choice isKindOfClass:NSData.class] ? choice : nil;
            if (!saveSound(NSUserDefaults.standardUserDefaults, soundsDirectory(),
                           wav ? nil : [choice lastPathComponent], self.menu.titleOfSelectedItem, wav)) {
                NSAlert *error = [NSAlert new];
                error.messageText = @"Couldn’t save this sound in Library/Sounds. Your previous choice is unchanged.";
                [error beginSheetModalForWindow:window completionHandler:nil];
            }
        }
        self.sheet = nil;
    }];
}
@end

void tm_show_sound_settings(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (@available(macOS 14.0, *)) [NSApp activate];
        else [NSApp activateIgnoringOtherApps:YES];
        NSWindow *window = NSApp.mainWindow;
        if (!window) {
            for (NSWindow *candidate in NSApp.windows) {
                if (candidate.canBecomeMainWindow) { window = candidate; break; }
            }
        }
        if (!window) return;
        [window makeKeyAndOrderFront:nil];
        if (!window.attachedSheet) [[TMSoundPicker new] showInWindow:window];
    });
}
