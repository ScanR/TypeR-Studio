// AppKit keeps the gesture phases that Chromium drops from DOM wheel events.
// Observe only this app's scroll events, without consuming or modifying them.
#import <AppKit/AppKit.h>
#include <node_api.h>

static id monitor;
static double lastScroll;
static BOOL mouse;

// Mac Mouse Fix synthesizes trackpad phases, including momentum, for a
// smoothed wheel. Identify the sender only for events received by this app.
static BOOL isMouseScroll(NSEvent *event) {
  if (event.phase == NSEventPhaseNone && event.momentumPhase == NSEventPhaseNone) return YES;
  CGEventRef cg = event.CGEvent;
  if (!cg) return NO;
  pid_t pid = (pid_t)CGEventGetIntegerValueField(cg, kCGEventSourceUnixProcessID);
  if (pid <= 0) return NO;
  static NSRunningApplication *sender;
  if (!sender || sender.processIdentifier != pid || sender.terminated)
    sender = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
  return [sender.bundleIdentifier isEqualToString:@"com.nuebling.mac-mouse-fix.helper"];
}

static napi_value wheelSource(napi_env env, napi_callback_info info) {
  napi_value result;
  if (lastScroll && NSProcessInfo.processInfo.systemUptime - lastScroll < 0.25)
    napi_get_boolean(env, mouse, &result);
  else
    napi_get_null(env, &result);
  return result;
}

static void stop(void *unused) {
  if (monitor) [NSEvent removeMonitor:monitor];
  monitor = nil;
}

NAPI_MODULE_INIT() {
  monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel
    handler:^NSEvent *(NSEvent *event) {
      mouse = isMouseScroll(event);
      lastScroll = NSProcessInfo.processInfo.systemUptime;
      return event;
    }];
  napi_add_env_cleanup_hook(env, stop, NULL);
  napi_value read;
  napi_create_function(env, "wheelSource", NAPI_AUTO_LENGTH, wheelSource, NULL, &read);
  return read;
}
