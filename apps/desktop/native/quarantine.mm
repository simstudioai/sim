#import <CoreServices/CoreServices.h>
#import <Foundation/Foundation.h>

#include <node_api.h>

#include <iterator>
#include <string>
#include <vector>

/**
 * Marks a downloaded file the way Chrome does (components/services/quarantine/quarantine_mac.mm):
 * the `com.apple.quarantine` attribute, so Gatekeeper checks it on first open, and Spotlight's
 * "Where from" with the address it came from. Electron leaves both out on macOS.
 */

extern "C" {
// Private, and what Chrome and Safari use to set "Where from": there is no public setter.
Boolean MDItemSetAttribute(MDItemRef, CFStringRef, CFTypeRef);
}

struct QuarantineRequest {
  std::string path;
  std::string source;
  std::string referrer;
  bool marked = false;
  napi_deferred deferred = nullptr;
  napi_async_work work = nullptr;
};

static NSString* StringFromUTF8(const std::string& value) {
  return [[NSString alloc] initWithBytes:value.data()
                                  length:value.size()
                                encoding:NSUTF8StringEncoding];
}

static NSURL* UrlFromUTF8(const std::string& value) {
  NSString* string = value.empty() ? nil : StringFromUTF8(value);
  return string ? [NSURL URLWithString:string] : nil;
}

static void AddWhereFroms(NSString* path, NSURL* source, NSURL* referrer) {
  MDItemRef item = MDItemCreate(kCFAllocatorDefault, (__bridge CFStringRef)path);
  if (!item) {
    return;
  }
  NSMutableArray* list = [NSMutableArray arrayWithCapacity:2];
  if (source) {
    [list addObject:source.absoluteString];
  }
  if (referrer) {
    [list addObject:referrer.absoluteString];
  }
  if (list.count > 0) {
    MDItemSetAttribute(item, kMDItemWhereFroms, (__bridge CFArrayRef)list);
  }
  CFRelease(item);
}

/** Keeps what the system already recorded and fills in only what it cannot infer. */
static bool AddQuarantine(NSString* path, NSURL* source, NSURL* referrer) {
  NSURL* file = [NSURL fileURLWithPath:path];
  id existing = nil;
  NSError* error = nil;
  if (![file getResourceValue:&existing forKey:NSURLQuarantinePropertiesKey error:&error]) {
    return false;
  }
  NSMutableDictionary* properties = [existing isKindOfClass:[NSDictionary class]]
                                        ? [existing mutableCopy]
                                        : [NSMutableDictionary dictionary];
  NSString* type_key = (__bridge NSString*)kLSQuarantineTypeKey;
  NSString* data_url_key = (__bridge NSString*)kLSQuarantineDataURLKey;
  NSString* origin_url_key = (__bridge NSString*)kLSQuarantineOriginURLKey;
  if (!properties[type_key]) {
    NSString* scheme = source.scheme.lowercaseString;
    bool web = [scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"];
    properties[type_key] = (__bridge NSString*)(web ? kLSQuarantineTypeWebDownload
                                                    : kLSQuarantineTypeOtherDownload);
  }
  if (!properties[data_url_key] && source) {
    properties[data_url_key] = source;
  }
  if (!properties[origin_url_key] && referrer) {
    properties[origin_url_key] = referrer;
  }
  return [file setResourceValue:properties forKey:NSURLQuarantinePropertiesKey error:&error];
}

/** Runs off the JS thread: both writes are file I/O, which a network volume can stall. */
static void ExecuteQuarantine(napi_env env, void* data) {
  (void)env;
  QuarantineRequest* request = static_cast<QuarantineRequest*>(data);
  @autoreleasepool {
    NSString* path = StringFromUTF8(request->path);
    if (!path) {
      return;
    }
    NSURL* source = UrlFromUTF8(request->source);
    NSURL* referrer = UrlFromUTF8(request->referrer);
    AddWhereFroms(path, source, referrer);
    request->marked = AddQuarantine(path, source, referrer);
  }
}

static void CompleteQuarantine(napi_env env, napi_status status, void* data) {
  QuarantineRequest* request = static_cast<QuarantineRequest*>(data);
  napi_value result;
  napi_get_boolean(env, status == napi_ok && request->marked, &result);
  napi_resolve_deferred(env, request->deferred, result);
  napi_delete_async_work(env, request->work);
  delete request;
}

static bool ReadString(napi_env env, napi_value value, const char* name, std::string* output) {
  napi_valuetype type;
  size_t length = 0;
  if (napi_typeof(env, value, &type) != napi_ok || type != napi_string ||
      napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) {
    std::string message = std::string(name) + " must be a string";
    napi_throw_type_error(env, nullptr, message.c_str());
    return false;
  }
  std::vector<char> buffer(length + 1);
  if (napi_get_value_string_utf8(env, value, buffer.data(), buffer.size(), &length) != napi_ok) {
    std::string message = std::string("could not read ") + name;
    napi_throw_type_error(env, nullptr, message.c_str());
    return false;
  }
  output->assign(buffer.data(), length);
  return true;
}

/** `quarantineFile(path, sourceUrl, referrerUrl)` resolves whether the file is now quarantined. */
static napi_value QuarantineFile(napi_env env, napi_callback_info info) {
  size_t argument_count = 3;
  napi_value arguments[3];
  if (napi_get_cb_info(env, info, &argument_count, arguments, nullptr, nullptr) != napi_ok ||
      argument_count != 3) {
    napi_throw_type_error(env, nullptr, "quarantineFile expects a path, a source and a referrer");
    return nullptr;
  }
  QuarantineRequest* request = new QuarantineRequest();
  if (!ReadString(env, arguments[0], "path", &request->path) ||
      !ReadString(env, arguments[1], "source", &request->source) ||
      !ReadString(env, arguments[2], "referrer", &request->referrer)) {
    delete request;
    return nullptr;
  }
  napi_value promise;
  napi_value resource_name;
  if (napi_create_promise(env, &request->deferred, &promise) != napi_ok ||
      napi_create_string_utf8(env, "SimQuarantineFile", NAPI_AUTO_LENGTH, &resource_name) !=
          napi_ok ||
      napi_create_async_work(env, nullptr, resource_name, ExecuteQuarantine, CompleteQuarantine,
                             request, &request->work) != napi_ok ||
      napi_queue_async_work(env, request->work) != napi_ok) {
    if (request->work) {
      napi_delete_async_work(env, request->work);
    }
    delete request;
    napi_throw_error(env, nullptr, "could not start quarantining the file");
    return nullptr;
  }
  return promise;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
      {"quarantineFile", nullptr, QuarantineFile, nullptr, nullptr, nullptr, napi_default,
       nullptr},
  };
  napi_define_properties(env, exports, std::size(properties), properties);
  return exports;
}
