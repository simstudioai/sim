#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Foundation/Foundation.h>

#include <node_api.h>

#include <algorithm>
#include <chrono>
#include <iterator>
#include <string>
#include <thread>

/**
 * Posts the organization's recording notice in the chat of a call, through the Accessibility API:
 * in Zoom's call window, or in the page of a Google Meet or Microsoft Teams call, found as
 * `meeting-speakers.mm` finds them. It acts only on what it identifies, by role and by the app's
 * English label, as that call's chat input, the button that opens its chat, and its Send button;
 * never on whatever has focus. It leaves a draft the person is typing alone, confirms the notice
 * then shows in the chat, takes back a notice it could not send, and stops within a few seconds,
 * saying how it went. Each post runs off the JavaScript thread.
 */

namespace {

constexpr float kMessagingTimeoutSeconds = 0.25f;
/** The whole post, from finding the call to seeing the notice in its chat. */
constexpr auto kPostBudget = std::chrono::milliseconds(5000);
constexpr auto kChatOpensWithin = std::chrono::milliseconds(1500);
constexpr auto kShownWithin = std::chrono::milliseconds(2000);
constexpr auto kPollEvery = std::chrono::milliseconds(100);
constexpr int kMaxNodes = 4000;
constexpr int kMaxDepth = 40;
constexpr NSUInteger kMaxWindows = 32;
constexpr NSUInteger kMaxChildren = 512;
constexpr NSUInteger kMaxNoticeLength = 1000;
constexpr NSUInteger kShownPrefixLength = 60;
/** How far above the chat's input its recipient picker is looked for. */
constexpr int kRecipientAncestors = 3;
constexpr size_t kMaxRequestBytes = 16 * 1024;
constexpr CGKeyCode kReturnKey = 36;

NSString* const kIdentifierAttribute = @"AXIdentifier";
NSString* const kPlaceholderAttribute = @"AXPlaceholderValue";
NSString* const kURLAttribute = @"AXURL";
NSString* const kZoomMeetingWindow = @"zm.meeting.window.main";

using Clock = std::chrono::steady_clock;

/** How one app's call shows its chat, by the English labels it gives each part. */
struct Chat {
  /** The identifier of the app's call window; nil for a call in a web page. */
  NSString* window;
  /**
   * For a call in a web page, what only its call shows: a label from each group, the first as
   * `speaker-apps.ts` reads it. A page missing any, such as the app's chats, is never acted on.
   */
  NSArray<NSArray<NSString*>*>* callMarkers;
  /** The button that opens the chat, by its whole label. */
  NSArray<NSString*>* openButtons;
  /** The chat's input, by how its label begins. */
  NSArray<NSString*>* inputs;
  /** The button that sends what the input holds, by its whole label. */
  NSArray<NSString*>* sendButtons;
  /** Whether Return in the input sends it, for a chat with no Send button to press. */
  bool sendsOnReturn;
  /**
   * For a chat that can be sent to one person, how its recipient picker's own title or value reads
   * when it sends to everyone; nil for a chat that always does.
   */
  NSArray<NSString*>* toEveryone;
};

const Chat* ChatOf(NSString* surface) {
  static const Chat zoom{kZoomMeetingWindow, nil, @[ @"Chat" ],
                         @[ @"Type message here", @"Message everyone" ], @[ @"Send" ], true,
                         @[ @"Everyone", @"To: Everyone" ]};
  static const Chat meet{nil, @[ @[ @"Leave call" ] ], @[ @"Chat with everyone" ],
                         @[ @"Send a message" ], @[ @"Send a message", @"Send message" ], false,
                         nil};
  // Not "Chat": in Teams' main window that also names the button for every other chat. The call's
  // own chat button is a marker too, so a main window showing call controls beside another chat
  // is not taken for the call.
  static const Chat teams{
      nil, @[ @[ @"Meeting controls" ], @[ @"Show conversation", @"Hide conversation" ] ],
      @[ @"Show conversation" ], @[ @"Type a message", @"Type a new message" ], @[ @"Send" ], false,
      nil};
  if ([surface isEqualToString:@"zoom"]) return &zoom;
  if ([surface isEqualToString:@"meet"]) return &meet;
  if ([surface isEqualToString:@"teams"]) return &teams;
  return nullptr;
}

struct PostWork {
  napi_async_work work = nullptr;
  napi_deferred deferred = nullptr;
  std::string request;
  std::string result;
};

NSString* Text(id value) {
  if (![value isKindOfClass:[NSString class]]) return nil;
  NSString* text = [(NSString*)value
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  return text.length > 0 ? text : nil;
}

/**
 * An element's attribute, nil when it has none or it could not be read; `unanswered`, when given, is
 * set when the app did not answer in time, as distinct from having none.
 */
id Attribute(AXUIElementRef element, NSString* attribute, BOOL* unanswered = nullptr) {
  AXUIElementSetMessagingTimeout(element, kMessagingTimeoutSeconds);
  CFTypeRef value = nullptr;
  AXError error = AXUIElementCopyAttributeValue(element, (__bridge CFStringRef)attribute, &value);
  if (error == kAXErrorCannotComplete && unanswered) *unanswered = YES;
  if (error != kAXErrorSuccess || !value) return nil;
  return CFBridgingRelease(value);
}

/** What one element says of itself, read in one message: what it is, is called, and holds. */
struct Node {
  NSString* role;
  NSString* subrole;
  /** Its title, description and placeholder, whichever it has. */
  NSArray<NSString*>* labels;
  NSArray* children;
};

NSArray<NSString*>* NodeAttributes() {
  static NSArray<NSString*>* attributes = @[
    (NSString*)kAXRoleAttribute, (NSString*)kAXSubroleAttribute, (NSString*)kAXTitleAttribute,
    (NSString*)kAXDescriptionAttribute, kPlaceholderAttribute, (NSString*)kAXChildrenAttribute
  ];
  return attributes;
}

/** The node, or false when the element would not say. */
bool ReadNode(AXUIElementRef element, Node& node) {
  AXUIElementSetMessagingTimeout(element, kMessagingTimeoutSeconds);
  CFArrayRef values = nullptr;
  if (AXUIElementCopyMultipleAttributeValues(element, (__bridge CFArrayRef)NodeAttributes(), 0,
                                             &values) != kAXErrorSuccess ||
      !values) {
    return false;
  }
  NSArray* read = CFBridgingRelease(values);
  if (read.count != NodeAttributes().count) return false;
  node.role = Text(read[0]);
  node.subrole = Text(read[1]);
  NSMutableArray<NSString*>* labels = [NSMutableArray array];
  for (NSUInteger i = 2; i <= 4; i++) {
    NSString* label = Text(read[i]);
    if (label) [labels addObject:label];
  }
  node.labels = labels;
  NSArray* children = [read[5] isKindOfClass:[NSArray class]] ? read[5] : @[];
  node.children = children.count > kMaxChildren
                      ? [children subarrayWithRange:NSMakeRange(0, kMaxChildren)]
                      : children;
  return true;
}

BOOL IsButton(const Node& node) {
  return [node.role isEqualToString:(NSString*)kAXButtonRole] ||
         [node.subrole isEqualToString:(NSString*)kAXToggleSubrole];
}

BOOL IsTextInput(const Node& node) {
  if ([node.subrole isEqualToString:(NSString*)kAXSecureTextFieldSubrole]) return NO;
  return [node.role isEqualToString:(NSString*)kAXTextAreaRole] ||
         [node.role isEqualToString:(NSString*)kAXTextFieldRole];
}

BOOL LabelIs(const Node& node, NSArray<NSString*>* names) {
  for (NSString* label in node.labels) {
    if ([names containsObject:label]) return YES;
  }
  return NO;
}

BOOL LabelBegins(const Node& node, NSArray<NSString*>* prefixes) {
  for (NSString* label in node.labels) {
    for (NSString* prefix in prefixes) {
      if ([label hasPrefix:prefix]) return YES;
    }
  }
  return NO;
}

typedef BOOL (^Matcher)(AXUIElementRef element, const Node& node);

/**
 * Each element under the root that matches, in tree order, not looking inside a match or inside
 * `skip`. Nil when the tree could not all be read in time, as an element missed could be the one.
 */
NSArray* FindAll(AXUIElementRef root, Matcher matches, AXUIElementRef skip,
                 Clock::time_point deadline) {
  NSMutableArray* found = [NSMutableArray array];
  NSMutableArray* stack = [NSMutableArray arrayWithObject:@[ (__bridge id)root, @0 ]];
  int nodes = 0;
  while (stack.count > 0) {
    if (++nodes > kMaxNodes || Clock::now() >= deadline) return nil;
    NSArray* entry = stack.lastObject;
    [stack removeLastObject];
    AXUIElementRef element = (__bridge AXUIElementRef)entry[0];
    int depth = [entry[1] intValue];
    if (skip && CFEqual(element, skip)) continue;
    Node node;
    if (!ReadNode(element, node)) continue;
    if (matches(element, node)) {
      [found addObject:(__bridge id)element];
      continue;
    }
    if (depth >= kMaxDepth) continue;
    for (NSInteger i = (NSInteger)node.children.count - 1; i >= 0; i--) {
      [stack addObject:@[ node.children[(NSUInteger)i], @(depth + 1) ]];
    }
  }
  return found;
}

NSString* Host(id value) {
  NSURL* url = nil;
  if ([value isKindOfClass:[NSURL class]]) url = value;
  else if ([value isKindOfClass:[NSString class]]) url = [NSURL URLWithString:value];
  if (![url.scheme isEqualToString:@"https"]) return nil;
  return url.host.lowercaseString;
}

/**
 * The call's window (one with the chat's window identifier) or the web area of its page, retained;
 * null when it shows none, setting `unreadable` when what it could not read might have been the
 * call. Only a page on the call's hosts is looked inside, for its call markers.
 */
AXUIElementRef FindSurface(AXUIElementRef app, const Chat& chat, NSSet<NSString*>* hosts,
                           Clock::time_point deadline, BOOL* unreadable) {
  id windows = Attribute(app, (NSString*)kAXWindowsAttribute);
  if (![windows isKindOfClass:[NSArray class]]) {
    *unreadable = YES;
    return nullptr;
  }
  NSUInteger count = 0;
  for (id window in (NSArray*)windows) {
    if (++count > kMaxWindows || Clock::now() >= deadline) {
      *unreadable = YES;
      return nullptr;
    }
    AXUIElementRef candidate = (__bridge AXUIElementRef)window;
    if (chat.window) {
      BOOL unanswered = NO;
      NSString* identifier = Text(Attribute(candidate, kIdentifierAttribute, &unanswered));
      if ([identifier isEqualToString:chat.window]) return (AXUIElementRef)CFRetain(candidate);
      // A window that did not say what it is might have been the call.
      if (unanswered) *unreadable = YES;
      continue;
    }
    NSArray* pages = FindAll(
        candidate,
        ^BOOL(AXUIElementRef element, const Node& node) {
          return [node.role isEqualToString:@"AXWebArea"];
        },
        nullptr, deadline);
    if (!pages) *unreadable = YES;
    for (id page in pages) {
      AXUIElementRef area = (__bridge AXUIElementRef)page;
      NSString* host = Host(Attribute(area, kURLAttribute));
      if (!host || ![hosts containsObject:host]) continue;
      NSMutableIndexSet* seen = [NSMutableIndexSet indexSet];
      NSArray* read = FindAll(
          area,
          ^BOOL(AXUIElementRef element, const Node& node) {
            [chat.callMarkers enumerateObjectsUsingBlock:^(NSArray<NSString*>* group,
                                                           NSUInteger index, BOOL* stop) {
              if (LabelIs(node, group)) [seen addIndex:index];
            }];
            return NO;
          },
          nullptr, deadline);
      if (!read) *unreadable = YES;
      if (read && seen.count == chat.callMarkers.count) return (AXUIElementRef)CFRetain(area);
    }
  }
  return nullptr;
}

NSString* Value(AXUIElementRef element) {
  id value = Attribute(element, (NSString*)kAXValueAttribute);
  return [value isKindOfClass:[NSString class]] ? value : nil;
}

BOOL SetValue(AXUIElementRef element, NSString* value) {
  AXUIElementSetMessagingTimeout(element, kMessagingTimeoutSeconds);
  return AXUIElementSetAttributeValue(element, kAXValueAttribute, (__bridge CFStringRef)value) ==
         kAXErrorSuccess;
}

BOOL Press(AXUIElementRef element) {
  AXUIElementSetMessagingTimeout(element, kMessagingTimeoutSeconds);
  return AXUIElementPerformAction(element, kAXPressAction) == kAXErrorSuccess;
}

BOOL IsEnabled(AXUIElementRef element) {
  id enabled = Attribute(element, (NSString*)kAXEnabledAttribute);
  return ![enabled isKindOfClass:[NSNumber class]] || [enabled boolValue];
}

/** Whether the input is what has the app's keyboard focus, after asking it to. */
BOOL Focus(AXUIElementRef app, AXUIElementRef input) {
  AXUIElementSetMessagingTimeout(input, kMessagingTimeoutSeconds);
  AXUIElementSetAttributeValue(input, kAXFocusedAttribute, kCFBooleanTrue);
  id focused = Attribute(app, (NSString*)kAXFocusedUIElementAttribute);
  return focused && CFEqual((__bridge CFTypeRef)focused, input);
}

BOOL PressReturn(pid_t pid) {
  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
  if (!source) return NO;
  CGEventRef down = CGEventCreateKeyboardEvent(source, kReturnKey, true);
  CGEventRef up = CGEventCreateKeyboardEvent(source, kReturnKey, false);
  BOOL created = down && up;
  if (created) {
    CGEventPostToPid(pid, down);
    CGEventPostToPid(pid, up);
  }
  if (down) CFRelease(down);
  if (up) CFRelease(up);
  CFRelease(source);
  return created;
}

/** Waits for `done`, looking again every little while, until `within` or the deadline. */
BOOL WaitFor(BOOL (^done)(void), std::chrono::milliseconds within, Clock::time_point deadline) {
  auto until = std::min(Clock::now() + within, deadline);
  while (true) {
    if (done()) return YES;
    if (Clock::now() + kPollEvery >= until) return NO;
    std::this_thread::sleep_for(kPollEvery);
  }
}

/** The chat's one input, opening the chat with its own button if need be; null when not found. */
AXUIElementRef FindInput(AXUIElementRef surface, const Chat& chat, Clock::time_point deadline,
                         NSString** status) {
  Matcher isInput = ^BOOL(AXUIElementRef element, const Node& node) {
    return IsTextInput(node) && LabelBegins(node, chat.inputs);
  };
  __block NSArray* inputs = FindAll(surface, isInput, nullptr, deadline);
  // Only a chat seen whole to be closed is opened: pressing the button of an open one closes it.
  if (inputs && inputs.count == 0) {
    NSArray* openers = FindAll(
        surface,
        ^BOOL(AXUIElementRef element, const Node& node) {
          return IsButton(node) && LabelIs(node, chat.openButtons);
        },
        nullptr, deadline);
    if (openers.count != 1 || !Press((__bridge AXUIElementRef)openers[0])) {
      *status = @"no_chat";
      return nullptr;
    }
    WaitFor(
        ^BOOL {
          inputs = FindAll(surface, isInput, nullptr, deadline);
          return inputs.count > 0;
        },
        kChatOpensWithin, deadline);
  }
  if (inputs.count != 1) {
    *status = !inputs ? @"unreadable" : inputs.count == 0 ? @"no_chat" : @"ambiguous";
    return nullptr;
  }
  return (AXUIElementRef)CFRetain((__bridge CFTypeRef)inputs[0]);
}

/**
 * How many messages in the chat hold the notice, the input aside; -1 when the chat could not all
 * be read.
 */
NSInteger CountShown(AXUIElementRef surface, AXUIElementRef input, NSString* text,
                     Clock::time_point deadline) {
  // A chat may break a message into lines or links, so only how it begins is looked for.
  NSString* probe = text.length > kShownPrefixLength ? [text substringToIndex:kShownPrefixLength]
                                                      : text;
  NSArray* shown = FindAll(
      surface,
      ^BOOL(AXUIElementRef element, const Node& node) {
        if (![node.role isEqualToString:(NSString*)kAXStaticTextRole]) return NO;
        if ([Value(element) containsString:probe]) return YES;
        for (NSString* label in node.labels) {
          if ([label containsString:probe]) return YES;
        }
        return NO;
      },
      input, deadline);
  return shown ? (NSInteger)shown.count : -1;
}

/**
 * Sends the notice from the chat's input; `posted`, or why not. `written`: what the input held once
 * Sim wrote to it, after it was seen empty, whether or not the write said it worked; nil when Sim
 * never wrote to it.
 */
NSString* Send(AXUIElementRef app, pid_t pid, AXUIElementRef surface, AXUIElementRef input,
               const Chat& chat, NSString* text, Clock::time_point deadline,
               NSString** written) {
  // Never over what the person is typing, whitespace included, nor over what cannot be read.
  NSString* typed = Value(input);
  if (!typed) return @"unreadable";
  if (typed.length > 0) return @"draft";
  Boolean settable = false;
  if (AXUIElementIsAttributeSettable(input, kAXValueAttribute, &settable) != kAXErrorSuccess ||
      !settable) {
    return @"not_settable";
  }
  // A write that reports failure may still have been made, so what the input holds is what counts.
  SetValue(input, text);
  NSString* shown = Value(input);
  *written = shown ?: text;
  if (![shown isEqualToString:text]) return @"not_settable";
  // A notice already in the chat, from an earlier recording of this call, is not this one.
  NSInteger before = CountShown(surface, input, text, deadline);
  NSArray* senders = FindAll(
      surface,
      ^BOOL(AXUIElementRef element, const Node& node) {
        return IsButton(node) && LabelIs(node, chat.sendButtons);
      },
      input, deadline);
  if (before < 0 || !senders) return @"unreadable";
  BOOL sent = NO;
  if (senders.count == 1 && IsEnabled((__bridge AXUIElementRef)senders[0])) {
    sent = Press((__bridge AXUIElementRef)senders[0]);
  } else if (senders.count == 0 && chat.sendsOnReturn && Focus(app, input)) {
    sent = PressReturn(pid);
  }
  if (!sent) return @"not_sent";
  BOOL shown = WaitFor(
      ^BOOL {
        return ![Value(input) isEqualToString:text] &&
               CountShown(surface, input, text, deadline) > before;
      },
      kShownWithin, deadline);
  return shown ? @"posted" : @"not_shown";
}

/**
 * Nil when the chat's recipient picker, the one pop-up or menu button nearest its input, reads as
 * sending to everyone by its own title or value; else `not_everyone`, or `unreadable`. Sent to one
 * person only, the notice would tell nobody else.
 */
NSString* Recipient(AXUIElementRef input, const Chat& chat, Clock::time_point deadline) {
  id scope = (__bridge id)input;
  for (int up = 0; up < kRecipientAncestors; up++) {
    scope = Attribute((__bridge AXUIElementRef)scope, (NSString*)kAXParentAttribute);
    if (!scope) return @"not_everyone";
    NSArray* pickers = FindAll(
        (__bridge AXUIElementRef)scope,
        ^BOOL(AXUIElementRef element, const Node& node) {
          return [node.role isEqualToString:(NSString*)kAXPopUpButtonRole] ||
                 [node.role isEqualToString:(NSString*)kAXMenuButtonRole];
        },
        input, deadline);
    if (!pickers) return @"unreadable";
    if (pickers.count == 0) continue;
    if (pickers.count != 1) return @"not_everyone";
    AXUIElementRef picker = (__bridge AXUIElementRef)pickers[0];
    NSString* title = Text(Attribute(picker, (NSString*)kAXTitleAttribute));
    NSString* value = Text(Value(picker));
    BOOL everyone = (title && [chat.toEveryone containsObject:title]) ||
                    (value && [chat.toEveryone containsObject:value]);
    return everyone ? nil : @"not_everyone";
  }
  return @"not_everyone";
}

/** Posts in the call's chat once it is found; `posted`, or why not. */
NSString* PostIn(AXUIElementRef app, pid_t pid, AXUIElementRef surface, const Chat& chat,
                 NSString* text, Clock::time_point deadline) {
  NSString* status = nil;
  AXUIElementRef input = FindInput(surface, chat, deadline, &status);
  if (!input) return status;
  if (chat.toEveryone) {
    NSString* recipient = Recipient(input, chat, deadline);
    if (recipient) {
      CFRelease(input);
      return recipient;
    }
  }
  NSString* written = nil;
  status = Send(app, pid, surface, input, chat, text, deadline, &written);
  // A notice that did not go, even one the app reworded, stays out of the input, so the person
  // never sends it by accident; but only the notice: whatever the person typed since stays.
  if (written && ![status isEqualToString:@"posted"]) {
    NSString* held = Value(input);
    if (held.length > 0 && ([held isEqualToString:text] || [held isEqualToString:written])) {
      SetValue(input, @"");
    }
  }
  CFRelease(input);
  return status;
}

NSString* Json(NSString* status) {
  return [NSString stringWithFormat:@"{\"status\":\"%@\"}", status];
}

/**
 * `{surface: 'zoom' | 'meet' | 'teams', bundleIds: string[], hosts: string[], text: string}` in,
 * and out `{status}`: `posted`; `no_call` when no app showed the call, so nothing was touched; or
 * why it was not posted, as `untrusted`, `invalid`, `unreadable`, `no_chat`, `ambiguous`,
 * `not_everyone`, `draft`, `not_settable`, `not_sent` or `not_shown`.
 */
NSString* Post(const std::string& request) {
  if (!AXIsProcessTrusted()) return Json(@"untrusted");
  NSData* data = [NSData dataWithBytes:request.data() length:request.size()];
  id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![parsed isKindOfClass:[NSDictionary class]]) return Json(@"invalid");
  NSDictionary* input = parsed;
  NSArray* bundleIds = input[@"bundleIds"];
  NSArray* hostList = input[@"hosts"];
  NSString* surface = input[@"surface"];
  NSString* text = Text(input[@"text"]);
  const Chat* chat = [surface isKindOfClass:[NSString class]] ? ChatOf(surface) : nullptr;
  if (!chat || ![bundleIds isKindOfClass:[NSArray class]] ||
      ![hostList isKindOfClass:[NSArray class]] || !text || text.length > kMaxNoticeLength) {
    return Json(@"invalid");
  }
  NSMutableSet<NSString*>* hosts = [NSMutableSet set];
  for (id host in hostList) {
    if ([host isKindOfClass:[NSString class]]) [hosts addObject:[host lowercaseString]];
  }
  if (!chat->window && hosts.count == 0) return Json(@"invalid");

  auto deadline = Clock::now() + kPostBudget;
  BOOL unreadable = NO;
  for (id bundleId in bundleIds) {
    if (![bundleId isKindOfClass:[NSString class]]) continue;
    for (NSRunningApplication* candidate in
         [NSRunningApplication runningApplicationsWithBundleIdentifier:bundleId]) {
      if (candidate.terminated) continue;
      AXUIElementRef app = AXUIElementCreateApplication(candidate.processIdentifier);
      if (!app) continue;
      AXUIElementSetMessagingTimeout(app, kMessagingTimeoutSeconds);
      AXUIElementRef found = FindSurface(app, *chat, hosts, deadline, &unreadable);
      NSString* status =
          found ? PostIn(app, candidate.processIdentifier, found, *chat, text, deadline) : nil;
      if (found) CFRelease(found);
      CFRelease(app);
      if (status) return Json(status);
    }
  }
  // Only a call certainly not shown lets the caller try another app: one unread might be this.
  return Json(unreadable ? @"unreadable" : @"no_call");
}

void Execute(napi_env, void* data) {
  auto* work = static_cast<PostWork*>(data);
  @autoreleasepool {
    NSString* result = Post(work->request);
    work->result = result.UTF8String ? result.UTF8String : "{\"status\":\"invalid\"}";
  }
}

void Complete(napi_env env, napi_status status, void* data) {
  auto* work = static_cast<PostWork*>(data);
  napi_value result;
  if (status == napi_ok &&
      napi_create_string_utf8(env, work->result.c_str(), work->result.size(), &result) ==
          napi_ok) {
    napi_resolve_deferred(env, work->deferred, result);
  } else {
    napi_value message;
    napi_create_string_utf8(env, "The post did not finish", NAPI_AUTO_LENGTH, &message);
    napi_value error;
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, work->deferred, error);
  }
  napi_delete_async_work(env, work->work);
  delete work;
}

/** post(request: string): Promise<string>, off the JavaScript thread. */
napi_value PostNotice(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value argument;
  napi_valuetype type = napi_undefined;
  size_t length = 0;
  if (napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_typeof(env, argument, &type) != napi_ok || type != napi_string ||
      napi_get_value_string_utf8(env, argument, nullptr, 0, &length) != napi_ok ||
      length > kMaxRequestBytes) {
    napi_throw_type_error(env, nullptr, "post expects a request");
    return nullptr;
  }
  auto* work = new PostWork();
  work->request.resize(length + 1);
  napi_get_value_string_utf8(env, argument, work->request.data(), length + 1, &length);
  work->request.resize(length);

  napi_value promise;
  napi_value name;
  if (napi_create_promise(env, &work->deferred, &promise) != napi_ok ||
      napi_create_string_utf8(env, "callNoticePost", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_async_work(env, nullptr, name, Execute, Complete, work, &work->work) !=
          napi_ok ||
      napi_queue_async_work(env, work->work) != napi_ok) {
    delete work;
    napi_throw_error(env, nullptr, "Could not start a post");
    return nullptr;
  }
  return promise;
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"post", nullptr, PostNotice, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, std::size(properties), properties);
  return exports;
}
