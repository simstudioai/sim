#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Foundation/Foundation.h>

#include <node_api.h>

#include <chrono>
#include <iterator>
#include <string>
#include <vector>

/**
 * Reads what a meeting app shows of its call through the Accessibility API: one bounded,
 * read-only snapshot of the call window (Zoom) or of the call's tab (a page on one of the given
 * hosts), as JSON. Nothing outside that window or tab is read, nothing is ever set or pressed, and
 * only static text gives its value, so what is typed into a field is never read. Each read runs
 * off the JavaScript thread, gives every message to the app a short timeout, and stops at a node,
 * depth and time budget, saying so.
 */

namespace {

constexpr float kMessagingTimeoutSeconds = 0.05f;
/** Zoom's call window is small; a call's web page, read for its participant list, is not. */
constexpr auto kWindowReadBudget = std::chrono::milliseconds(300);
constexpr int kMaxWindowNodes = 1500;
constexpr auto kPageReadBudget = std::chrono::milliseconds(500);
constexpr int kMaxPageNodes = 3000;
constexpr int kMaxDepth = 40;
/** Finding the call's window or tab, before reading it. */
constexpr auto kSearchBudget = std::chrono::milliseconds(300);
constexpr int kMaxSearchNodes = 800;
constexpr int kMaxSearchDepth = 20;
constexpr NSUInteger kMaxWindows = 32;
constexpr NSUInteger kMaxChildren = 512;
constexpr NSUInteger kMaxTextLength = 200;
constexpr size_t kMaxRequestBytes = 16 * 1024;

NSString* const kIdentifierAttribute = @"AXIdentifier";
NSString* const kURLAttribute = @"AXURL";
NSString* const kZoomMeetingWindow = @"zm.meeting.window.main";

using Clock = std::chrono::steady_clock;

struct Budget {
  Clock::time_point deadline;
  int maxNodes;
  int nodes = 0;
  bool exhausted = false;
  /** Something was left unread: an element that would not answer, or past a depth or child cap. */
  bool partial = false;

  bool Spend() {
    if (!exhausted && (nodes >= maxNodes || Clock::now() >= deadline)) exhausted = true;
    if (exhausted) return false;
    nodes++;
    return true;
  }
};

struct ReadWork {
  napi_async_work work = nullptr;
  napi_deferred deferred = nullptr;
  std::string request;
  std::string result;
};

NSArray<NSString*>* NodeAttributes() {
  static NSArray<NSString*>* attributes = @[
    (NSString*)kAXRoleAttribute, (NSString*)kAXSubroleAttribute,
    (NSString*)kAXRoleDescriptionAttribute, (NSString*)kAXTitleAttribute,
    (NSString*)kAXDescriptionAttribute, kIdentifierAttribute, (NSString*)kAXChildrenAttribute
  ];
  return attributes;
}

/** Text worth keeping, trimmed and cut short on a whole character; nil for anything else. */
NSString* Text(id value) {
  if (![value isKindOfClass:[NSString class]]) return nil;
  NSString* text = [(NSString*)value
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (text.length == 0) return nil;
  if (text.length <= kMaxTextLength) return text;
  NSUInteger end = kMaxTextLength;
  NSRange last = [text rangeOfComposedCharacterSequenceAtIndex:end - 1];
  if (NSMaxRange(last) > end) end = last.location;
  return [text substringToIndex:end];
}

/** The attributes of one element in one message, or nil when the app would not say. */
NSArray* ReadAttributes(AXUIElementRef element, NSArray<NSString*>* attributes) {
  // Set on each element, since only the application element's own setting is certain to hold.
  AXUIElementSetMessagingTimeout(element, kMessagingTimeoutSeconds);
  CFArrayRef values = nullptr;
  if (AXUIElementCopyMultipleAttributeValues(element, (__bridge CFArrayRef)attributes, 0,
                                             &values) != kAXErrorSuccess ||
      !values) {
    return nil;
  }
  NSArray* read = CFBridgingRelease(values);
  return read.count == attributes.count ? read : nil;
}

NSArray* Children(id value) {
  if (![value isKindOfClass:[NSArray class]]) return @[];
  NSArray* children = value;
  return children.count > kMaxChildren ? [children subarrayWithRange:NSMakeRange(0, kMaxChildren)]
                                       : children;
}

/**
 * The element and what it holds, leaving out whatever has no text and holds nothing with any. Only
 * static text is asked its value: what is typed into a field, as a chat message, is never read.
 */
NSDictionary* Snapshot(AXUIElementRef element, int depth, Budget& budget) {
  if (!budget.Spend()) return nil;
  NSArray* values = ReadAttributes(element, NodeAttributes());
  if (!values) {
    budget.partial = true;
    return nil;
  }
  NSString* role = Text(values[0]);
  NSString* subrole = Text(values[1]);
  BOOL secure = [role isEqualToString:@"AXSecureTextField"] ||
                [subrole isEqualToString:(NSString*)kAXSecureTextFieldSubrole];
  BOOL staticText = [role isEqualToString:(NSString*)kAXStaticTextRole];
  NSMutableDictionary* node = [NSMutableDictionary dictionary];
  node[@"role"] = role ?: @"";
  if (subrole) node[@"subrole"] = subrole;
  NSString* roleDescription = Text(values[2]);
  if (roleDescription) node[@"roleDescription"] = roleDescription;
  NSString* title = Text(values[3]);
  if (title) node[@"title"] = title;
  NSString* description = Text(values[4]);
  if (description) node[@"description"] = description;
  NSString* value = nil;
  if (staticText) {
    CFTypeRef read = nullptr;
    if (AXUIElementCopyAttributeValue(element, kAXValueAttribute, &read) == kAXErrorSuccess &&
        read) {
      value = Text(CFBridgingRelease(read));
    }
  }
  if (value) node[@"value"] = value;
  NSString* identifier = Text(values[5]);
  if (identifier) node[@"identifier"] = identifier;
  BOOL hasText = title || description || value || identifier;

  if (secure) return hasText ? node : nil;
  // A roster missing someone could pass for a call of two, so anything cut short says so.
  id children = values[6];
  NSUInteger childCount = [children isKindOfClass:[NSArray class]] ? [children count] : 0;
  if (childCount > kMaxChildren || (depth >= kMaxDepth && childCount > 0)) budget.partial = true;
  if (depth >= kMaxDepth) return hasText ? node : nil;
  NSMutableArray* kept = [NSMutableArray array];
  for (id child in Children(values[6])) {
    NSDictionary* snapshot = Snapshot((__bridge AXUIElementRef)child, depth + 1, budget);
    if (snapshot) [kept addObject:snapshot];
    if (budget.exhausted) break;
  }
  if (kept.count > 0) node[@"children"] = kept;
  return hasText || kept.count > 0 ? node : nil;
}

NSString* Host(id value) {
  NSURL* url = nil;
  if ([value isKindOfClass:[NSURL class]]) url = value;
  else if ([value isKindOfClass:[NSString class]]) url = [NSURL URLWithString:value];
  if (![url.scheme isEqualToString:@"https"]) return nil;
  return url.host.lowercaseString;
}

/** The first web area on one of these hosts under the element, retained; null when none. */
AXUIElementRef FindWebArea(AXUIElementRef element, NSSet<NSString*>* hosts, int depth,
                           Budget& search) {
  if (depth > kMaxSearchDepth || !search.Spend()) return nullptr;
  NSArray* values = ReadAttributes(
      element, @[ (NSString*)kAXRoleAttribute, (NSString*)kAXChildrenAttribute ]);
  if (!values) return nullptr;
  if ([Text(values[0]) isEqualToString:@"AXWebArea"]) {
    CFTypeRef url = nullptr;
    if (AXUIElementCopyAttributeValue(element, (__bridge CFStringRef)kURLAttribute, &url) ==
            kAXErrorSuccess &&
        url) {
      NSString* host = Host(CFBridgingRelease(url));
      if (host && [hosts containsObject:host]) return (AXUIElementRef)CFRetain(element);
    }
    // A page on any other host is not the call, and nothing inside it is read.
    return nullptr;
  }
  for (id child in Children(values[1])) {
    AXUIElementRef found = FindWebArea((__bridge AXUIElementRef)child, hosts, depth + 1, search);
    if (found || search.exhausted) return found;
  }
  return nullptr;
}

NSArray* Windows(AXUIElementRef app) {
  CFTypeRef windows = nullptr;
  if (AXUIElementCopyAttributeValue(app, kAXWindowsAttribute, &windows) != kAXErrorSuccess ||
      !windows) {
    return @[];
  }
  NSArray* all = CFBridgingRelease(windows);
  if (![all isKindOfClass:[NSArray class]]) return @[];
  return all.count > kMaxWindows ? [all subarrayWithRange:NSMakeRange(0, kMaxWindows)] : all;
}

/** The call's window or tab in one app, retained; null when it shows none. */
AXUIElementRef FindSurface(AXUIElementRef app, BOOL zoom, NSSet<NSString*>* hosts) {
  Budget search{Clock::now() + kSearchBudget, kMaxSearchNodes};
  for (id window in Windows(app)) {
    if (!search.Spend()) return nullptr;
    AXUIElementRef element = (__bridge AXUIElementRef)window;
    if (zoom) {
      CFTypeRef identifier = nullptr;
      if (AXUIElementCopyAttributeValue(element, (__bridge CFStringRef)kIdentifierAttribute,
                                        &identifier) == kAXErrorSuccess &&
          identifier) {
        NSString* text = Text(CFBridgingRelease(identifier));
        if ([text isEqualToString:kZoomMeetingWindow]) return (AXUIElementRef)CFRetain(element);
      }
      continue;
    }
    AXUIElementRef found = FindWebArea(element, hosts, 0, search);
    if (found) return found;
  }
  return nullptr;
}

NSString* Json(NSDictionary* object) {
  NSData* data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
  return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]
              : @"{\"status\":\"unreadable\"}";
}

/**
 * `{bundleIds: string[], surface: 'zoom' | 'web', hosts: string[]}` in, and out
 * `{status: 'ok', complete, root}`, or a status of `untrusted`, `no_call`, `unreadable` or
 * `invalid`.
 */
NSString* Read(const std::string& request) {
  if (!AXIsProcessTrusted()) return Json(@{@"status" : @"untrusted"});
  NSData* data = [NSData dataWithBytes:request.data() length:request.size()];
  id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![parsed isKindOfClass:[NSDictionary class]]) return Json(@{@"status" : @"invalid"});
  NSDictionary* input = parsed;
  NSArray* bundleIds = input[@"bundleIds"];
  NSArray* hostList = input[@"hosts"];
  NSString* surface = input[@"surface"];
  if (![bundleIds isKindOfClass:[NSArray class]] || ![hostList isKindOfClass:[NSArray class]] ||
      !([surface isEqual:@"zoom"] || [surface isEqual:@"web"])) {
    return Json(@{@"status" : @"invalid"});
  }
  BOOL zoom = [surface isEqualToString:@"zoom"];
  NSMutableSet<NSString*>* hosts = [NSMutableSet set];
  for (id host in hostList) {
    if ([host isKindOfClass:[NSString class]]) [hosts addObject:[host lowercaseString]];
  }
  if (!zoom && hosts.count == 0) return Json(@{@"status" : @"invalid"});

  for (id bundleId in bundleIds) {
    if (![bundleId isKindOfClass:[NSString class]]) continue;
    for (NSRunningApplication* candidate in
         [NSRunningApplication runningApplicationsWithBundleIdentifier:bundleId]) {
      if (candidate.terminated) continue;
      AXUIElementRef app = AXUIElementCreateApplication(candidate.processIdentifier);
      if (!app) continue;
      AXUIElementSetMessagingTimeout(app, kMessagingTimeoutSeconds);
      AXUIElementRef found = FindSurface(app, zoom, hosts);
      CFRelease(app);
      if (!found) continue;
      Budget budget = zoom ? Budget{Clock::now() + kWindowReadBudget, kMaxWindowNodes}
                           : Budget{Clock::now() + kPageReadBudget, kMaxPageNodes};
      NSDictionary* root = Snapshot(found, 0, budget);
      CFRelease(found);
      if (!root) return Json(@{@"status" : @"unreadable"});
      return Json(@{@"status" : @"ok", @"complete" : @(!budget.exhausted && !budget.partial), @"root" : root});
    }
  }
  return Json(@{@"status" : @"no_call"});
}

void Execute(napi_env, void* data) {
  auto* work = static_cast<ReadWork*>(data);
  @autoreleasepool {
    NSString* result = Read(work->request);
    work->result = result.UTF8String ? result.UTF8String : "{\"status\":\"unreadable\"}";
  }
}

void Complete(napi_env env, napi_status status, void* data) {
  auto* work = static_cast<ReadWork*>(data);
  napi_value result;
  if (status == napi_ok &&
      napi_create_string_utf8(env, work->result.c_str(), work->result.size(), &result) ==
          napi_ok) {
    napi_resolve_deferred(env, work->deferred, result);
  } else {
    napi_value message;
    napi_create_string_utf8(env, "The read did not finish", NAPI_AUTO_LENGTH, &message);
    napi_value error;
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, work->deferred, error);
  }
  napi_delete_async_work(env, work->work);
  delete work;
}

/** read(request: string): Promise<string>, off the JavaScript thread. */
napi_value ReadSnapshot(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value argument;
  napi_valuetype type = napi_undefined;
  size_t length = 0;
  if (napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_typeof(env, argument, &type) != napi_ok || type != napi_string ||
      napi_get_value_string_utf8(env, argument, nullptr, 0, &length) != napi_ok ||
      length > kMaxRequestBytes) {
    napi_throw_type_error(env, nullptr, "read expects a request");
    return nullptr;
  }
  auto* work = new ReadWork();
  work->request.resize(length + 1);
  napi_get_value_string_utf8(env, argument, work->request.data(), length + 1, &length);
  work->request.resize(length);

  napi_value promise;
  napi_value name;
  if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
      napi_create_string_utf8(env, "meetingSpeakersRead", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_async_work(env, nullptr, name, Execute, Complete, work, &work->work) !=
          napi_ok ||
      napi_queue_async_work(env, work->work) != napi_ok) {
    delete work;
    napi_throw_error(env, nullptr, "Could not start a read");
    return nullptr;
  }
  return promise;
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"read", nullptr, ReadSnapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, std::size(properties), properties);
  return exports;
}
