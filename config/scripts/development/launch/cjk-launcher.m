#import <AppKit/AppKit.h>
#include <fcntl.h>

@interface CjkLauncher : NSObject <NSApplicationDelegate>
@property(nonatomic, strong) NSTask *task;
@end

@implementation CjkLauncher
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    NSString *root = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CjkSourceRoot"];
    NSURL *directory = [NSURL fileURLWithPath:root isDirectory:YES];
    NSString *log = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Logs/cjk-startup.log"];
    int fd = open(log.fileSystemRepresentation, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0600);
    if (fd < 0) {
        [NSApp terminate:nil];
        return;
    }
    NSFileHandle *output = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:YES];
    self.task = [[NSTask alloc] init];
    self.task.currentDirectoryURL = directory;
    self.task.executableURL = [directory URLByAppendingPathComponent:@"cjk.command"];
    self.task.standardInput = NSFileHandle.fileHandleWithNullDevice;
    self.task.standardOutput = output;
    self.task.standardError = output;
    self.task.terminationHandler = ^(NSTask *task) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [NSApp terminate:nil];
        });
    };
    NSError *error = nil;
    if (![self.task launchAndReturnError:&error]) {
        [output writeData:[error.localizedDescription dataUsingEncoding:NSUTF8StringEncoding]];
        [NSApp terminate:nil];
    }
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    if (self.task.running) {
        [self.task terminate];
    }
}
@end

int main(void) {
    @autoreleasepool {
        __attribute__((objc_precise_lifetime)) CjkLauncher *launcher = [CjkLauncher new];
        NSApplication *app = NSApplication.sharedApplication;
        if (getenv("ORCA_BACKGROUND_LAUNCH")) {
            [app setActivationPolicy:NSApplicationActivationPolicyProhibited];
        }
        app.delegate = launcher;
        [app run];
    }
    return 0;
}
