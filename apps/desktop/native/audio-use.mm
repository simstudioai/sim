#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>

#include <node_api.h>

#include <iterator>
#include <memory>
#include <mutex>
#include <set>
#include <string>
#include <utility>
#include <vector>

/**
 * Says which processes are using a microphone or playing sound, and again whenever that changes.
 * Core Audio keeps the list for any process to read: this opens no device, hears nothing, and needs
 * no permission.
 */

struct AudioUser {
  pid_t pid;
  std::string bundle_id;
  bool input;
  bool output;
  bool operator==(const AudioUser& other) const {
    return pid == other.pid && bundle_id == other.bundle_id && input == other.input &&
           output == other.output;
  }
};
using AudioUsers = std::vector<AudioUser>;

constexpr AudioObjectPropertyAddress Property(
    AudioObjectPropertySelector selector,
    AudioObjectPropertyScope scope = kAudioObjectPropertyScopeGlobal) {
  return {selector, scope, kAudioObjectPropertyElementMain};
}

/** What can change about a process when it starts or stops using sound. */
constexpr AudioObjectPropertyAddress kProcessProperties[] = {
    Property(kAudioProcessPropertyIsRunningInput), Property(kAudioProcessPropertyIsRunningOutput),
    Property(kAudioProcessPropertyIsRunning),
    Property(kAudioProcessPropertyDevices, kAudioObjectPropertyScopeInput),
    Property(kAudioProcessPropertyDevices, kAudioObjectPropertyScopeOutput)};

/** Core Audio can miss telling a listener about a process that has only just appeared. */
constexpr int64_t kSecondLookNanoseconds = 1 * NSEC_PER_SEC;

/** Everything below is touched on this queue only, but for the JavaScript function. */
static dispatch_queue_t Queue() {
  static dispatch_queue_t queue =
      dispatch_queue_create("ai.sim.desktop.audio-use", DISPATCH_QUEUE_SERIAL);
  return queue;
}
static bool gWatching = false;
static bool gSecondLookDue = false;
static std::set<AudioObjectID> gProcesses;
static AudioUsers gLastUsers;

static std::mutex gCallbackMutex;
static napi_threadsafe_function gCallback = nullptr;

static std::vector<AudioObjectID> ReadProcesses() {
  const AudioObjectPropertyAddress address = Property(kAudioHardwarePropertyProcessObjectList);
  UInt32 size = 0;
  if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &address, 0, nullptr, &size) !=
      noErr) {
    return {};
  }
  std::vector<AudioObjectID> processes(size / sizeof(AudioObjectID));
  if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &address, 0, nullptr, &size,
                                 processes.data()) != noErr) {
    return {};
  }
  processes.resize(size / sizeof(AudioObjectID));
  return processes;
}

template <typename Value>
static Value ReadProcess(AudioObjectID process, AudioObjectPropertySelector selector) {
  const AudioObjectPropertyAddress address = Property(selector);
  Value value = {};
  UInt32 size = sizeof(value);
  // A process that has just ended answers with an error, and is no longer using anything.
  return AudioObjectGetPropertyData(process, &address, 0, nullptr, &size, &value) == noErr
             ? value
             : Value{};
}

static std::string ReadBundleId(AudioObjectID process) {
  CFStringRef bundle_id = ReadProcess<CFStringRef>(process, kAudioProcessPropertyBundleID);
  if (!bundle_id) return {};
  NSString* text = CFBridgingRelease(bundle_id);
  return text.UTF8String ? text.UTF8String : "";
}

static void Report(const AudioUsers& users) {
  std::lock_guard<std::mutex> lock(gCallbackMutex);
  if (!gCallback) return;
  auto* payload = new AudioUsers(users);
  if (napi_call_threadsafe_function(gCallback, payload, napi_tsfn_nonblocking) != napi_ok) {
    delete payload;
  }
}

static void Refresh();

/** One block for every listener, because removing a listener takes the block that was added. */
static AudioObjectPropertyListenerBlock Listener() {
  static AudioObjectPropertyListenerBlock listener =
      ^(UInt32, const AudioObjectPropertyAddress*) {
        Refresh();
        if (gSecondLookDue) return;
        gSecondLookDue = true;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kSecondLookNanoseconds), Queue(), ^{
          gSecondLookDue = false;
          Refresh();
        });
      };
  return listener;
}

static void Listen(AudioObjectID object, const AudioObjectPropertyAddress& address, bool listen) {
  if (listen) {
    AudioObjectAddPropertyListenerBlock(object, &address, Queue(), Listener());
  } else {
    AudioObjectRemovePropertyListenerBlock(object, &address, Queue(), Listener());
  }
}

static void Refresh() {
  if (!gWatching) return;
  const std::vector<AudioObjectID> current = ReadProcesses();
  const std::set<AudioObjectID> processes(current.begin(), current.end());
  for (AudioObjectID process : processes) {
    if (gProcesses.count(process)) continue;
    for (const auto& property : kProcessProperties) Listen(process, property, true);
  }
  // The listeners of a process that has gone went with it.
  gProcesses = processes;

  AudioUsers users;
  for (AudioObjectID process : processes) {
    const bool input = ReadProcess<UInt32>(process, kAudioProcessPropertyIsRunningInput);
    const bool output = ReadProcess<UInt32>(process, kAudioProcessPropertyIsRunningOutput);
    if (!input && !output) continue;
    users.push_back({ReadProcess<pid_t>(process, kAudioProcessPropertyPID), ReadBundleId(process),
                     input, output});
  }
  if (users == gLastUsers) return;
  gLastUsers = std::move(users);
  Report(gLastUsers);
}

static void StopWatching() {
  {
    std::lock_guard<std::mutex> lock(gCallbackMutex);
    if (!gCallback) return;
    napi_release_threadsafe_function(gCallback, napi_tsfn_abort);
    gCallback = nullptr;
  }
  dispatch_sync(Queue(), ^{
    gWatching = false;
    Listen(kAudioObjectSystemObject, Property(kAudioHardwarePropertyProcessObjectList), false);
    for (AudioObjectID process : gProcesses) {
      for (const auto& property : kProcessProperties) Listen(process, property, false);
    }
    gProcesses.clear();
    gLastUsers.clear();
  });
}

static void CallJavaScript(napi_env env, napi_value callback, void*, void* data) {
  std::unique_ptr<AudioUsers> users(static_cast<AudioUsers*>(data));
  if (!env || !callback) return;
  napi_value list;
  napi_create_array_with_length(env, users->size(), &list);
  for (size_t i = 0; i < users->size(); i++) {
    const AudioUser& user = (*users)[i];
    napi_value entry, pid, bundle_id, input, output;
    napi_create_object(env, &entry);
    napi_create_int32(env, user.pid, &pid);
    napi_create_string_utf8(env, user.bundle_id.c_str(), user.bundle_id.size(), &bundle_id);
    napi_set_named_property(env, entry, "pid", pid);
    napi_set_named_property(env, entry, "bundleId", bundle_id);
    napi_get_boolean(env, user.input, &input);
    napi_get_boolean(env, user.output, &output);
    napi_set_named_property(env, entry, "input", input);
    napi_set_named_property(env, entry, "output", output);
    napi_set_element(env, list, static_cast<uint32_t>(i), entry);
  }
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  napi_call_function(env, undefined, callback, 1, &list, nullptr);
}

/** start(callback): whether it is now watching. Replaces whoever was watching before. */
static napi_value Start(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value callback;
  napi_valuetype type = napi_undefined;
  if (napi_get_cb_info(env, info, &count, &callback, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_typeof(env, callback, &type) != napi_ok || type != napi_function) {
    napi_throw_type_error(env, nullptr, "start expects a function");
    return nullptr;
  }
  StopWatching();

  bool started = false;
  if (@available(macOS 14.2, *)) {
    napi_value name;
    napi_create_string_utf8(env, "audioUse", NAPI_AUTO_LENGTH, &name);
    napi_threadsafe_function function = nullptr;
    started = napi_create_threadsafe_function(env, callback, nullptr, name, 0, 1, nullptr, nullptr,
                                              nullptr, CallJavaScript, &function) == napi_ok;
    if (started) {
      napi_unref_threadsafe_function(env, function);
      {
        std::lock_guard<std::mutex> lock(gCallbackMutex);
        gCallback = function;
      }
      dispatch_async(Queue(), ^{
        gWatching = true;
        Listen(kAudioObjectSystemObject, Property(kAudioHardwarePropertyProcessObjectList), true);
        Refresh();
      });
    }
  }
  napi_value result;
  napi_get_boolean(env, started, &result);
  return result;
}

static napi_value Stop(napi_env env, napi_callback_info) {
  StopWatching();
  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"start", nullptr, Start, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"stop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, std::size(properties), properties);
  napi_add_env_cleanup_hook(env, [](void*) { StopWatching(); }, nullptr);
  return exports;
}
