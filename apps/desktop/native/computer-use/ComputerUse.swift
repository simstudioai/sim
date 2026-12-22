import AppKit
import ApplicationServices
import Carbon
import Contacts
import EventKit
import ScreenCaptureKit

nonisolated(unsafe) var cancellationRequested: sig_atomic_t = 0
func checkCancellation() throws {
    if cancellationRequested != 0 { throw ComputerError("cancelled", "Computer-use operation was cancelled.") }
}
/// Set by every input path the moment it reaches the target app; a request that fails before then
/// changed nothing, so its snapshot stays valid and the error reports `dispatchState: not_started`.
nonisolated(unsafe) var inputDispatched = false

struct ComputerError: Error {
    let code: String
    let message: String
    let dispatchState: String?
    init(_ code: String, _ message: String, dispatchState: String? = nil) { self.code = code; self.message = message; self.dispatchState = dispatchState }
}
/// A request's arguments. An input sequence or batch step is itself a request's arguments, with its action.
struct Parameters: Decodable {
    var action: String?
    var steps: [Parameters]?
    var activateFirst: Bool?
    var permission: String?
    var bundleId: String?
    var snapshotId: String?
    var elementId: String?
    /// A batch step may name its element by label (and role) instead, resolved when the step runs.
    var label: String?
    var role: String?
    var windowId: String?
    var includeScreenshot: Bool?
    var x: Double?
    var y: Double?
    var toX: Double?
    var toY: Double?
    var deltaX: Double?
    var deltaY: Double?
    var text: String?
    var value: String?
    var key: String?
    var button: String?
    var clickCount: Int?
    var accessibilityAction: String?
    var command: AppCommand?
    var expected: Expectation?
}
/// The reminder or event as the user saw it when approving an update; the write is refused if a field it changes has moved since.
struct Expectation: Decodable {
    var title: String
    var due: String?
    var priority: Int?
    var completed: Bool?
    var start: String?
    var end: String?
    var location: String?
    var notes: String?
}
/// One allowlisted app command. Commands go through EventKit and Contacts, never Apple Events or
/// scripts, so they cannot reach a shell; each is a typed create, a bounded read, a reminder or
/// event update by id, or additions to a contact. Nothing is ever deleted or overwritten on a contact.
struct AppCommand: Decodable {
    var name: String
    var id: String?
    var titleContains: String?
    var nameContains: String?
    var from: String?
    var to: String?
    var includeCompleted: Bool?
    var completed: Bool?
    var clearDue: Bool?
    var title: String?
    var notes: String?
    var due: String?
    var listId: String?
    var priority: Int?
    var start: String?
    var end: String?
    var allDay: Bool?
    var location: String?
    var calendarId: String?
    var alertMinutesBefore: Int?
    var givenName: String?
    var familyName: String?
    var organization: String?
    var jobTitle: String?
    var emails: [String]?
    var phones: [String]?
    var groupId: String?
}
/// Keeps a long text's start and end around "…" within `max` UTF-16 units, so a check of how a text ends can be made.
func boundedEnds(_ text: String, _ max: Int) -> String {
    guard text.utf16.count > max else { return text }
    let tail = String(bounded(String(text.reversed()), max / 4).reversed())
    return bounded(text, max - tail.utf16.count - 1) + "…" + tail
}
/// At most `max` UTF-16 units, the unit the reply's schema counts, cut on a character boundary:
/// Swift's `prefix` counts characters, and one emoji can be several units.
func bounded(_ text: String, _ max: Int) -> String {
    guard text.utf16.count > max else { return text }
    var units = 0
    return String(text.prefix { character in
        units += character.utf16.count
        return units <= max
    })
}
func invalidCommand(_ message: String) -> ComputerError { ComputerError("invalid_arguments", message, dispatchState: "not_started") }
/// A required, trimmed text field of bounded length.
func commandText(_ value: String?, _ field: String, max: Int = 1024) throws -> String {
    let text = (value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, text.count <= max else { throw invalidCommand("\(field) is required and limited to \(max) characters.") }
    return text
}
func optionalText(_ value: String?, _ field: String, max: Int = 1024) throws -> String? {
    guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return try commandText(value, field, max: max)
}
/// The event store for reminders, available only once the user has granted full Reminders access.
/// Checking never prompts; the grant happens from settings, outside the tool call.
func remindersStore() throws -> EKEventStore {
    guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess else {
        throw ComputerError("reminders_permission_required", "Allow Reminders access for Mothership in System Settings, then retry.", dispatchState: "not_started")
    }
    return EKEventStore()
}
/// A due date: `YYYY-MM-DD` is date-only; a date-time is ISO 8601, and one without an offset is this
/// Mac's local time, as typing it into the app would be.
func dueComponents(_ text: String, _ field: String = "Due") throws -> DateComponents {
    var calendar = Calendar(identifier: .gregorian)
    if text.range(of: #"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"#, options: .regularExpression) != nil {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        let components = DateComponents(calendar: calendar, year: parts[0], month: parts[1], day: parts[2])
        guard components.isValidDate else { throw invalidCommand("\(field) is not a real date.") }
        return DateComponents(year: parts[0], month: parts[1], day: parts[2])
    }
    guard let date = isoDateTime(text) else { throw invalidCommand("\(field) must be YYYY-MM-DD or a real ISO 8601 date-time.") }
    calendar.timeZone = .current
    return calendar.dateComponents([.year, .month, .day, .hour, .minute, .second, .timeZone], from: date)
}
/// Reminders or Calendar access as the status reports it, read without prompting.
func eventKitAuthorization(_ type: EKEntityType) -> String {
    switch EKEventStore.authorizationStatus(for: type) {
    case .fullAccess: return "granted"
    case .notDetermined: return "not_determined"
    default: return "denied"
    }
}
func contactsAuthorization() -> String {
    switch CNContactStore.authorizationStatus(for: .contacts) {
    case .authorized: return "granted"
    case .notDetermined: return "not_determined"
    default: return "denied"
    }
}
func calendarStore() throws -> EKEventStore {
    guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else {
        throw ComputerError("calendars_permission_required", "Allow Calendar access for Mothership in System Settings, then retry.", dispatchState: "not_started")
    }
    return EKEventStore()
}
func contactStore() throws -> CNContactStore {
    guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else {
        throw ComputerError("contacts_permission_required", "Allow Contacts access for Mothership in System Settings, then retry.", dispatchState: "not_started")
    }
    return CNContactStore()
}
/// The Gregorian calendar in this Mac's time zone, so `YYYY-MM-DD` means the same day whatever calendar the user prefers.
func localGregorian() -> Calendar {
    var calendar = Calendar(identifier: .gregorian); calendar.timeZone = .current
    return calendar
}
// [0-9], not \d: ICU's \d also matches other scripts' digits, which Int() cannot read.
let isoDateTimePattern = try! NSRegularExpression(pattern: #"^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.[0-9]{1,9})?)?(?:(Z)|([+-])([0-9]{2}):([0-9]{2}))?$"#)
/// An ISO 8601 date-time; without an offset it is this Mac's local time. Fractions of a second do not
/// matter to a calendar item, so they are dropped. Every field must be in range: `ISO8601DateFormatter`
/// rolls Feb 30 into March and accepts any offset, so a zoned time is checked part by part.
func isoDateTime(_ text: String) -> Date? {
    guard let match = isoDateTimePattern.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
    func part(_ index: Int) -> String? { Range(match.range(at: index), in: text).map { String(text[$0]) } }
    func number(_ index: Int) -> Int? { part(index).flatMap { Int($0) } }
    var zone: TimeZone?
    if part(7) != nil { zone = TimeZone(secondsFromGMT: 0) }
    if let sign = part(8), let hours = number(9), let minutes = number(10) {
        guard minutes < 60, hours < 14 || (hours == 14 && minutes == 0) else { return nil }
        zone = TimeZone(secondsFromGMT: (sign == "-" ? -1 : 1) * (hours * 3600 + minutes * 60))
    }
    guard let zone else {
        // A local time keeps the formatter, which resolves a repeated hour at a daylight-saving change.
        let whole = String(text.prefix(19))
        let local = DateFormatter(); local.locale = Locale(identifier: "en_US_POSIX"); local.timeZone = .current
        local.dateFormat = whole.count == 16 ? "yyyy-MM-dd'T'HH:mm" : "yyyy-MM-dd'T'HH:mm:ss"
        local.isLenient = false
        return local.date(from: whole)
    }
    var calendar = Calendar(identifier: .gregorian); calendar.timeZone = zone
    let components = DateComponents(year: number(1), month: number(2), day: number(3), hour: number(4), minute: number(5), second: number(6) ?? 0)
    guard components.isValidDate(in: calendar) else { return nil }
    return calendar.date(from: components)
}
/// An event boundary: an ISO 8601 date-time (local without an offset), or `YYYY-MM-DD` for all-day events.
func eventDate(_ text: String?, _ field: String, allDay: Bool) throws -> Date {
    let text = try commandText(text, field, max: 64)
    if allDay {
        let parts = try dueComponents(text, field)
        guard parts.hour == nil, let date = localGregorian().date(from: parts) else { throw invalidCommand("All-day \(field) must be YYYY-MM-DD.") }
        return date
    }
    guard let date = isoDateTime(text) else { throw invalidCommand("\(field) must be a real ISO 8601 date-time.") }
    return date
}
/// Reminders matching a predicate; EventKit only offers the asynchronous fetch.
func fetchReminders(_ store: EKEventStore, _ predicate: NSPredicate) async -> [EKReminder] {
    await withCheckedContinuation { continuation in
        store.fetchReminders(matching: predicate) { continuation.resume(returning: $0 ?? []) }
    }
}
/// A reminder as reads and confirmations report it.
func reminderItem(_ reminder: EKReminder) -> [String: Any] {
    var item: [String: Any] = [
        "id": reminder.calendarItemIdentifier, "title": bounded((reminder.title ?? ""), 1024),
        "list": bounded(reminder.calendar.title, 1024), "priority": reminder.priority, "completed": reminder.isCompleted,
    ]
    if let notes = reminder.notes, !notes.isEmpty { item["notes"] = bounded(notes, 8000) }
    if let due = reminder.dueDateComponents { item["due"] = dueText(due) }
    return item
}
/// Due components written back the way commands take them: `YYYY-MM-DD`, or this Mac's local `YYYY-MM-DDTHH:MM:SS`.
func dueText(_ due: DateComponents) -> String {
    let day = String(format: "%04d-%02d-%02d", due.year ?? 0, due.month ?? 0, due.day ?? 0)
    guard due.hour != nil else { return day }
    var source = Calendar(identifier: .gregorian); source.timeZone = due.timeZone ?? .current
    guard let date = source.date(from: due) else { return day }
    let local = localGregorian().dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
    return String(format: "%04d-%02d-%02dT%02d:%02d:%02d", local.year ?? 0, local.month ?? 0, local.day ?? 0, local.hour ?? 0, local.minute ?? 0, local.second ?? 0)
}
/// Up to 50 reminders, incomplete unless asked otherwise, optionally in one list and matching part of a
/// title; or the one reminder with `id`, which an update reads to show its current values.
func findReminders(_ command: AppCommand) async throws -> [String: Any] {
    let contains = try optionalText(command.titleContains, "titleContains", max: 256)
    let store = try remindersStore()
    if let id = command.id {
        let found = (store.calendarItem(withIdentifier: id) as? EKReminder).map { [reminderItem($0)] } ?? []
        return ["kind": "command", "command": command.name, "reminders": found, "truncated": false]
    }
    var lists: [EKCalendar]?
    if let listId = command.listId {
        guard let found = store.calendar(withIdentifier: listId), found.allowedEntityTypes.contains(.reminder) else {
            throw ComputerError("list_unavailable", "No reminder list has this id; call list_reminder_lists.", dispatchState: "not_started")
        }
        lists = [found]
    }
    let predicate = command.includeCompleted == true
        ? store.predicateForReminders(in: lists)
        : store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: lists)
    var matches = await fetchReminders(store, predicate)
    if let contains { matches = matches.filter { ($0.title ?? "").localizedCaseInsensitiveContains(contains) } }
    return ["kind": "command", "command": command.name, "reminders": matches.prefix(50).map(reminderItem), "truncated": matches.count > 50]
}
/// A date as commands take it: `YYYY-MM-DD` for all-day, else this Mac's local `YYYY-MM-DDTHH:MM:SS`.
func localText(_ date: Date, allDay: Bool) -> String {
    let parts = localGregorian().dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
    let day = String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    return allDay ? day : day + String(format: "T%02d:%02d:%02d", parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0)
}
/// An event as reads and confirmations report it.
func eventItem(_ event: EKEvent) -> [String: Any] {
    var item: [String: Any] = [
        "id": event.eventIdentifier ?? event.calendarItemIdentifier, "title": bounded(event.title ?? "", 1024),
        "list": bounded(event.calendar.title, 1024), "allDay": event.isAllDay, "recurring": event.hasRecurrenceRules,
        "start": localText(event.startDate, allDay: event.isAllDay), "end": localText(event.endDate, allDay: event.isAllDay),
    ]
    if let location = event.location, !location.isEmpty { item["location"] = bounded(location, 1024) }
    if let notes = event.notes, !notes.isEmpty { item["notes"] = bounded(notes, 8000) }
    return item
}
/// Whether a read had to shorten this value; an update cannot check a value it never saw in full.
func shortened(_ value: String?, _ max: Int) -> Bool { (value?.utf16.count ?? 0) > max }
/// A non-recurring event's start and end within the same 31-day limit a create has.
func checkEventSpan(_ start: Date, _ end: Date, allDay: Bool) throws {
    guard allDay ? end >= start : end > start else { throw invalidCommand("End must be after start.") }
    // Calendar days, so a daylight-saving change inside the span does not shorten the limit.
    guard let limit = localGregorian().date(byAdding: .day, value: 31, to: start), end <= limit else {
        throw invalidCommand("An event can last at most 31 days.")
    }
}
/// The keys a contact read or confirmation needs: its name, organization, emails and phones.
let contactReadKeys: [CNKeyDescriptor] = [
    CNContactFormatter.descriptorForRequiredKeys(for: .fullName), CNContactOrganizationNameKey as CNKeyDescriptor,
    CNContactEmailAddressesKey as CNKeyDescriptor, CNContactPhoneNumbersKey as CNKeyDescriptor,
]
/// A contact as reads report it: its name only, never its emails, phones or notes.
func contactItem(_ contact: CNContact) -> [String: Any] {
    let name = CNContactFormatter.string(from: contact, style: .fullName) ?? ""
    var item: [String: Any] = ["id": contact.identifier, "title": bounded(name.isEmpty ? contact.organizationName : name, 1024)]
    if !contact.organizationName.isEmpty { item["organization"] = bounded(contact.organizationName, 1024) }
    return item
}
/// An email compared without case.
func emailKey(_ email: String) -> String { email.lowercased() }
/// A phone compared without its formatting, but with its dialing controls: `5550100,123` pauses
/// before the extension and `5550100;123` waits, so they are different numbers.
/// Digits from any script read as the same number.
func phoneKey(_ phone: String) -> String {
    String(phone.compactMap { character -> Character? in
        if let digit = character.wholeNumberValue, character.isNumber, (0...9).contains(digit) { return Character(String(digit)) }
        return "+*#,;".contains(character) ? character : nil
    })
}
/// Whether the contact has a record in this account. A unified contact links records from several
/// accounts and its own id names no container, so the account's contacts are searched for it too.
func contactHasRecord(_ store: CNContactStore, _ id: String, in account: String) throws -> Bool {
    if try store.containers(matching: CNContainer.predicateForContainerOfContact(withIdentifier: id)).first?.identifier == account { return true }
    let request = CNContactFetchRequest(keysToFetch: [CNContactIdentifierKey as CNKeyDescriptor])
    request.predicate = CNContact.predicateForContactsInContainer(withIdentifier: account)
    var found = false
    try store.enumerateContacts(with: request) { candidate, stop in
        if candidate.identifier == id { found = true; stop.pointee = true }
    }
    return found
}
/// The contact with this id, or nil when there is none; any other Contacts failure is thrown, not read as missing.
func fetchContact(_ store: CNContactStore, _ id: String) throws -> CNContact? {
    do { return try store.unifiedContact(withIdentifier: id, keysToFetch: contactReadKeys) }
    catch let error as CNError where error.code == .recordDoesNotExist { return nil }
}
/// Emails and phones a command adds, checked as a create checks them.
func contactValues(_ command: AppCommand) throws -> (emails: [String], phones: [String]) {
    let emails = try (command.emails ?? []).map { try commandText($0, "Email", max: 320) }
    let phones = try (command.phones ?? []).map { try commandText($0, "Phone", max: 64) }
    guard emails.count <= 5, phones.count <= 5 else { throw invalidCommand("A contact takes at most 5 emails and 5 phones.") }
    guard emails.allSatisfy({ $0.contains("@") }) else { throw invalidCommand("Each email needs an @.") }
    return (emails, phones)
}
func runAppCommand(_ command: AppCommand, expected: Expectation? = nil) throws -> [String: Any] {
    switch command.name {
    case "update_reminder":
        let id = try commandText(command.id, "id", max: 256)
        let title = try command.title.map { try commandText($0, "Title") }
        // Blank notes clear them, as deleting them in the app would; others are trimmed, as a create trims them.
        if let notes = command.notes, notes.count > 8000 { throw invalidCommand("Notes are limited to 8000 characters.") }
        if let priority = command.priority, ![0, 1, 5, 9].contains(priority) { throw invalidCommand("Priority must be 0 (none), 1 (high), 5 (medium) or 9 (low).") }
        if command.due != nil && command.clearDue == true { throw invalidCommand("Pass due or clearDue, not both.") }
        let due = try command.due.map { try dueComponents($0) }
        guard title != nil || command.notes != nil || command.priority != nil || due != nil || command.clearDue == true || command.completed != nil else {
            throw invalidCommand("An update needs at least one field to change.")
        }
        let store = try remindersStore()
        guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else {
            throw ComputerError("not_found", "No reminder has this id; call find_reminders.", dispatchState: "not_started")
        }
        guard reminder.calendar.allowsContentModifications else { throw ComputerError("list_read_only", "This reminder list is read-only.", dispatchState: "not_started") }
        guard let expected else { throw invalidCommand("An update needs the values the user approved.") }
        if (title != nil && shortened(reminder.title, 1024)) || (command.notes != nil && shortened(reminder.notes, 8000)) {
            throw ComputerError("too_long_to_compare", "This reminder's title or notes are too long to show in full; change them in Reminders.", dispatchState: "not_started")
        }
        let now = reminderItem(reminder)
        let moved = (title != nil && now["title"] as? String != expected.title)
            || ((due != nil || command.clearDue == true) && now["due"] as? String != expected.due)
            || (command.priority != nil && now["priority"] as? Int != expected.priority)
            || (command.completed != nil && now["completed"] as? Bool != expected.completed)
            || (command.notes != nil && now["notes"] as? String != expected.notes)
        guard !moved else {
            throw ComputerError("reminder_changed", "This reminder changed while the user was confirming; read it again with find_reminders before retrying.", dispatchState: "not_started")
        }
        if let title { reminder.title = title }
        if let notes = command.notes { reminder.notes = try optionalText(notes, "Notes", max: 8000) }
        if let priority = command.priority { reminder.priority = priority }
        if let due { reminder.dueDateComponents = due }
        if command.clearDue == true { reminder.dueDateComponents = nil }
        if let completed = command.completed { reminder.isCompleted = completed }
        try checkCancellation()
        inputDispatched = true
        try store.save(reminder, commit: true)
        return ["kind": "command", "command": command.name, "updated": ["id": reminder.calendarItemIdentifier, "title": bounded((reminder.title ?? ""), 1024), "list": bounded(reminder.calendar.title, 1024)]]
    case "find_events":
        let contains = try optionalText(command.titleContains, "titleContains", max: 256)
        if let id = command.id {
            let store = try calendarStore()
            return ["kind": "command", "command": command.name, "events": store.event(withIdentifier: id).map { [eventItem($0)] } ?? [], "truncated": false]
        }
        guard let fromText = command.from, let toText = command.to else { throw invalidCommand("Pass id, or from and to.") }
        let from = try eventDate(fromText, "from", allDay: !fromText.contains("T"))
        // A date-only `to` includes that whole day.
        let toDay = !toText.contains("T")
        let toStart = try eventDate(toText, "to", allDay: toDay)
        let to = toDay ? localGregorian().date(byAdding: .day, value: 1, to: toStart) ?? toStart : toStart
        try checkEventSpan(from, to, allDay: false)
        let store = try calendarStore()
        var calendars: [EKCalendar]?
        if let calendarId = command.calendarId {
            guard let found = store.calendar(withIdentifier: calendarId), found.allowedEntityTypes.contains(.event) else {
                throw ComputerError("list_unavailable", "No calendar has this id; call list_calendars.", dispatchState: "not_started")
            }
            calendars = [found]
        }
        var matches = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: calendars))
        if let contains { matches = matches.filter { ($0.title ?? "").localizedCaseInsensitiveContains(contains) } }
        matches.sort { $0.startDate < $1.startDate }
        return ["kind": "command", "command": command.name, "events": matches.prefix(50).map(eventItem), "truncated": matches.count > 50]
    case "update_event":
        let id = try commandText(command.id, "id", max: 256)
        let title = try command.title.map { try commandText($0, "Title") }
        if let location = command.location, location.count > 1024 { throw invalidCommand("Location is limited to 1024 characters.") }
        if let notes = command.notes, notes.count > 8000 { throw invalidCommand("Notes are limited to 8000 characters.") }
        guard title != nil || command.start != nil || command.end != nil || command.location != nil || command.notes != nil else {
            throw invalidCommand("An update needs at least one field to change.")
        }
        let store = try calendarStore()
        guard let event = store.event(withIdentifier: id) else {
            throw ComputerError("not_found", "No event has this id; call find_events.", dispatchState: "not_started")
        }
        guard !event.hasRecurrenceRules else {
            throw ComputerError("recurring_unsupported", "This event repeats; change it in Calendar so the user picks which occurrences.", dispatchState: "not_started")
        }
        guard event.calendar.allowsContentModifications else { throw ComputerError("list_read_only", "This calendar is read-only.", dispatchState: "not_started") }
        guard let currentStart = event.startDate, let currentEnd = event.endDate else {
            throw ComputerError("not_found", "This event has no dates; call find_events.", dispatchState: "not_started")
        }
        let start = try command.start.map { try eventDate($0, "Start", allDay: event.isAllDay) } ?? currentStart
        let end = try command.end.map { try eventDate($0, "End", allDay: event.isAllDay) } ?? currentEnd
        // An existing event may already be longer than a new one can be; only a new time is checked.
        if command.start != nil || command.end != nil { try checkEventSpan(start, end, allDay: event.isAllDay) }
        guard let expected else { throw invalidCommand("An update needs the values the user approved.") }
        if (title != nil && shortened(event.title, 1024)) || (command.location != nil && shortened(event.location, 1024)) || (command.notes != nil && shortened(event.notes, 8000)) {
            throw ComputerError("too_long_to_compare", "This event's title, location or notes are too long to show in full; change them in Calendar.", dispatchState: "not_started")
        }
        let now = eventItem(event)
        let moved = (title != nil && now["title"] as? String != expected.title)
            // Either boundary is checked when either changes: the one kept is saved beside the one moved.
            || ((command.start != nil || command.end != nil) && (now["start"] as? String != expected.start || now["end"] as? String != expected.end))
            || (command.location != nil && now["location"] as? String != expected.location)
            || (command.notes != nil && now["notes"] as? String != expected.notes)
        guard !moved else {
            throw ComputerError("event_changed", "This event changed while the user was confirming; read it again with find_events before retrying.", dispatchState: "not_started")
        }
        if let title { event.title = title }
        event.startDate = start; event.endDate = end
        if let location = command.location { event.location = try optionalText(location, "Location") }
        if let notes = command.notes { event.notes = try optionalText(notes, "Notes", max: 8000) }
        try checkCancellation()
        inputDispatched = true
        try store.save(event, span: .thisEvent, commit: true)
        return ["kind": "command", "command": command.name, "updated": ["id": event.eventIdentifier ?? id, "title": bounded(event.title ?? "", 1024), "list": bounded(event.calendar.title, 1024)]]
    case "find_contacts":
        let store = try contactStore()
        if let id = command.id {
            let found = try fetchContact(store, id)
            return ["kind": "command", "command": command.name, "contacts": found.map { [contactItem($0)] } ?? [], "truncated": false]
        }
        let name = try commandText(command.nameContains, "nameContains", max: 256)
        guard name.count >= 2 else { throw invalidCommand("nameContains needs at least 2 characters.") }
        let matches = try store.unifiedContacts(matching: CNContact.predicateForContacts(matchingName: name), keysToFetch: contactReadKeys)
        return ["kind": "command", "command": command.name, "contacts": matches.prefix(50).map(contactItem), "truncated": matches.count > 50]
    case "update_contact":
        let id = try commandText(command.id, "id", max: 256)
        let (emails, phones) = try contactValues(command)
        guard !emails.isEmpty || !phones.isEmpty || command.groupId != nil else { throw invalidCommand("An update needs an email, phone or group to add.") }
        let store = try contactStore()
        guard let contact = try fetchContact(store, id), let changed = contact.mutableCopy() as? CNMutableContact else {
            throw ComputerError("not_found", "No contact has this id; call find_contacts.", dispatchState: "not_started")
        }
        var group: CNGroup?
        if let groupId = command.groupId {
            guard let found = try store.groups(matching: CNGroup.predicateForGroups(withIdentifiers: [groupId])).first else {
                throw ComputerError("list_unavailable", "No contact group has this id; call list_contact_groups.", dispatchState: "not_started")
            }
            // A group's members must live in the group's own account.
            guard let groupAccount = try store.containers(matching: CNContainer.predicateForContainerOfGroup(withIdentifier: found.identifier)).first?.identifier,
                  try contactHasRecord(store, contact.identifier, in: groupAccount) else {
                throw ComputerError("group_other_account", "This group is in a different account from the contact; add it in Contacts.", dispatchState: "not_started")
            }
            group = found
        }
        // Only additions: existing values stay, and no value is added twice, from the contact or the request.
        var knownEmails = Set(contact.emailAddresses.map { emailKey($0.value as String) })
        var knownPhones = Set(contact.phoneNumbers.map { phoneKey($0.value.stringValue) })
        changed.emailAddresses += emails.filter { knownEmails.insert(emailKey($0)).inserted }.map { CNLabeledValue(label: CNLabelWork, value: $0 as NSString) }
        changed.phoneNumbers += phones.filter { knownPhones.insert(phoneKey($0)).inserted }.map { CNLabeledValue(label: CNLabelPhoneNumberMain, value: CNPhoneNumber(stringValue: $0)) }
        let request = CNSaveRequest(); request.update(changed)
        if let group { request.addMember(contact, to: group) }
        try checkCancellation()
        inputDispatched = true
        try store.execute(request)
        let item = contactItem(contact)
        return ["kind": "command", "command": command.name, "updated": ["id": contact.identifier, "title": item["title"] ?? "", "list": bounded(group?.name ?? "Contacts", 1024)]]
    case "list_reminder_lists":
        let allLists = try remindersStore().calendars(for: .reminder)
        let lists = allLists.prefix(200).map { list -> [String: Any] in
            ["id": list.calendarIdentifier, "title": bounded(list.title, 1024), "allowsModifications": list.allowsContentModifications]
        }
        return ["kind": "command", "command": command.name, "items": lists, "truncated": allLists.count > 200]
    case "create_reminder":
        let title = try commandText(command.title, "Title")
        let notes = try optionalText(command.notes, "Notes", max: 8000)
        guard [0, 1, 5, 9].contains(command.priority ?? 0) else { throw invalidCommand("Priority must be 0 (none), 1 (high), 5 (medium) or 9 (low).") }
        let due = try command.due.map { try dueComponents($0) }
        let store = try remindersStore()
        let list: EKCalendar
        if let listId = command.listId {
            guard let found = store.calendar(withIdentifier: listId), found.allowedEntityTypes.contains(.reminder) else {
                throw ComputerError("list_unavailable", "No reminder list has this id; call list_reminder_lists.", dispatchState: "not_started")
            }
            list = found
        } else {
            guard let fallback = store.defaultCalendarForNewReminders() else { throw ComputerError("list_unavailable", "Reminders has no default list; pass listId.", dispatchState: "not_started") }
            list = fallback
        }
        guard list.allowsContentModifications else { throw ComputerError("list_read_only", "This reminder list is read-only.", dispatchState: "not_started") }
        let reminder = EKReminder(eventStore: store)
        reminder.calendar = list; reminder.title = title; reminder.notes = notes
        reminder.priority = command.priority ?? 0; reminder.dueDateComponents = due
        try checkCancellation()
        inputDispatched = true
        try store.save(reminder, commit: true)
        return ["kind": "command", "command": command.name, "created": ["id": reminder.calendarItemIdentifier, "title": bounded(title, 1024), "list": bounded(list.title, 1024)]]
    case "list_calendars":
        let allCalendars = try calendarStore().calendars(for: .event)
        let calendars = allCalendars.prefix(200).map { calendar -> [String: Any] in
            ["id": calendar.calendarIdentifier, "title": bounded(calendar.title, 1024), "allowsModifications": calendar.allowsContentModifications]
        }
        return ["kind": "command", "command": command.name, "items": calendars, "truncated": allCalendars.count > 200]
    case "create_event":
        let title = try commandText(command.title, "Title")
        let allDay = command.allDay ?? false
        let start = try eventDate(command.start, "Start", allDay: allDay)
        let end = try eventDate(command.end, "End", allDay: allDay)
        try checkEventSpan(start, end, allDay: allDay)
        let location = try optionalText(command.location, "Location")
        let notes = try optionalText(command.notes, "Notes", max: 8000)
        if let minutes = command.alertMinutesBefore, !(0...40_320).contains(minutes) { throw invalidCommand("alertMinutesBefore must be 0 to 40320.") }
        let store = try calendarStore()
        let calendar: EKCalendar
        if let calendarId = command.calendarId {
            guard let found = store.calendar(withIdentifier: calendarId), found.allowedEntityTypes.contains(.event) else {
                throw ComputerError("list_unavailable", "No calendar has this id; call list_calendars.", dispatchState: "not_started")
            }
            calendar = found
        } else {
            guard let fallback = store.defaultCalendarForNewEvents else { throw ComputerError("list_unavailable", "Calendar has no default calendar; pass calendarId.", dispatchState: "not_started") }
            calendar = fallback
        }
        guard calendar.allowsContentModifications else { throw ComputerError("list_read_only", "This calendar is read-only.", dispatchState: "not_started") }
        let event = EKEvent(eventStore: store)
        event.calendar = calendar; event.title = title; event.isAllDay = allDay
        event.startDate = start; event.endDate = end; event.location = location; event.notes = notes
        if let minutes = command.alertMinutesBefore { event.addAlarm(EKAlarm(relativeOffset: TimeInterval(-minutes * 60))) }
        try checkCancellation()
        inputDispatched = true
        try store.save(event, span: .thisEvent, commit: true)
        return ["kind": "command", "command": command.name, "created": ["id": event.eventIdentifier ?? event.calendarItemIdentifier, "title": bounded(title, 1024), "list": bounded(calendar.title, 1024)]]
    case "list_contact_groups":
        let allGroups = try contactStore().groups(matching: nil)
        let groups = allGroups.prefix(200).map { group -> [String: Any] in
            ["id": group.identifier, "title": bounded(group.name, 1024), "allowsModifications": true]
        }
        return ["kind": "command", "command": command.name, "items": groups, "truncated": allGroups.count > 200]
    case "create_contact_group":
        let name = try commandText(command.title, "Group name")
        let store = try contactStore()
        // A group with this name already exists after a lost reply; return it rather than add a twin.
        if let existing = try store.groups(matching: nil).first(where: { $0.name == name }) {
            return ["kind": "command", "command": command.name, "created": ["id": existing.identifier, "title": name, "list": "Contacts"]]
        }
        let group = CNMutableGroup(); group.name = name
        let request = CNSaveRequest(); request.add(group, toContainerWithIdentifier: nil)
        try checkCancellation()
        inputDispatched = true
        try store.execute(request)
        return ["kind": "command", "command": command.name, "created": ["id": group.identifier, "title": name, "list": "Contacts"]]
    case "create_contact":
        let given = try optionalText(command.givenName, "Given name"), family = try optionalText(command.familyName, "Family name")
        let organization = try optionalText(command.organization, "Organization"), jobTitle = try optionalText(command.jobTitle, "Job title")
        guard given != nil || family != nil || organization != nil else { throw invalidCommand("A contact needs a name or an organization.") }
        let (emails, phones) = try contactValues(command)
        let store = try contactStore()
        var group: CNGroup?
        if let groupId = command.groupId {
            guard let found = try store.groups(matching: CNGroup.predicateForGroups(withIdentifiers: [groupId])).first else {
                throw ComputerError("list_unavailable", "No contact group has this id; call list_contact_groups.", dispatchState: "not_started")
            }
            group = found
        }
        let contact = CNMutableContact()
        contact.givenName = given ?? ""; contact.familyName = family ?? ""
        contact.organizationName = organization ?? ""; contact.jobTitle = jobTitle ?? ""
        contact.emailAddresses = emails.map { CNLabeledValue(label: CNLabelWork, value: $0 as NSString) }
        contact.phoneNumbers = phones.map { CNLabeledValue(label: CNLabelPhoneNumberMain, value: CNPhoneNumber(stringValue: $0)) }
        // A group's members must live in the group's own account, so the contact is saved there.
        let container = try group.flatMap { try store.containers(matching: CNContainer.predicateForContainerOfGroup(withIdentifier: $0.identifier)).first?.identifier }
        let request = CNSaveRequest(); request.add(contact, toContainerWithIdentifier: container)
        if let group { request.addMember(contact, to: group) }
        try checkCancellation()
        inputDispatched = true
        try store.execute(request)
        let display = [given, family].compactMap { $0 }.joined(separator: " ")
        let title = bounded((display.isEmpty ? organization ?? "" : display), 1024)
        return ["kind": "command", "command": command.name, "created": ["id": contact.identifier, "title": title, "list": bounded((group?.name ?? "Contacts"), 1024)]]
    default:
        throw ComputerError("unknown_command", "Unknown app command.", dispatchState: "not_started")
    }
}
struct Request: Decodable { let id: String; let method: String; let params: Parameters }
func required<T>(_ value: T?, _ name: String) throws -> T {
    guard let value else { throw ComputerError("invalid_arguments", "Missing \(name).") }; return value
}
func axCheck(_ result: AXError) throws {
    guard result == .success else { throw ComputerError("accessibility_error", "Accessibility operation failed (\(result.rawValue)); observe the app again before retrying.") }
}
/// A press that opens a sheet, alert or modal panel holds the app's Accessibility reply until that UI
/// is up, so for a press `cannotComplete` after the messaging timeout means the request was delivered.
/// Any other failure may follow an effect, so it counts as dispatched unless Accessibility rejected the
/// request before the app saw it.
func dispatchAX(_ element: AXUIElement, press: Bool = false, _ operation: (AXUIElement) -> AXError) throws {
    AXUIElementSetMessagingTimeout(element, 2)
    let result = operation(element)
    if ![.illegalArgument, .attributeUnsupported, .actionUnsupported, .notImplemented, .apiDisabled].contains(result) { inputDispatched = true }
    if result == .success || result == .cannotComplete && press { return }
    try axCheck(result)
}
/// Performs an advertised Accessibility action. An element can still refuse it (Finder and file-panel
/// cells answer AXOpen with attributeUnsupported, -25205); nothing reached the app, so the snapshot stays valid.
func performAXAction(_ element: AXUIElement, _ action: String, press: Bool = false) throws {
    var refused = false
    do {
        try dispatchAX(element, press: press) { element in
            let result = AXUIElementPerformAction(element, action as CFString)
            refused = result == .actionUnsupported || result == .attributeUnsupported
            return result
        }
    } catch where refused {
        // The fallback click needs the app in front, so the activation step comes first.
        throw ComputerError("unsupported_action", "The element refused this action although it advertises it. Use another of its actions, or click it: a click then sends pointer input, which needs the app in front (activateFirst: true). clickCount 2 opens most files and folders.")
    }
}
/// Some apps (Calendar on macOS 26) answer AXPress on a menu item by opening its menu with the item
/// highlighted instead of running it. Return runs the highlighted item, as it would for a keyboard user.
func completeMenuPress(_ item: AXUIElement, pid: pid_t) async throws {
    let submenu = (attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []).contains { attribute($0, kAXRoleAttribute) as? String == kAXMenuRole }
    guard attribute(item, kAXRoleAttribute) as? String == kAXMenuItemRole, !submenu else { return }
    try await Task.sleep(for: .milliseconds(250))
    try checkCancellation()
    // A press that ran its item closes the item's menu (a closed menu has no height). Return runs the
    // highlighted item, so it is sent only while this item's own menu is open and the app highlights it.
    guard let rawMenu = attribute(item, kAXParentAttribute), CFGetTypeID(rawMenu) == AXUIElementGetTypeID(),
          case let menu = unsafeBitCast(rawMenu, to: AXUIElement.self), attribute(menu, kAXRoleAttribute) as? String == kAXMenuRole,
          (elementRect(menu)?.height ?? 0) > 0, attribute(item, kAXSelectedAttribute) as? Bool == true else { return }
    try postKey(pid: pid, code: 36)
}
/// The items of a pop-up button's menu, whether the menu is open or closed, with their titles and enabled state.
func popUpMenuItems(_ popUp: AXUIElement) -> [(element: AXUIElement, title: String?, enabled: Bool)] {
    (attribute(popUp, kAXChildrenAttribute) as? [AXUIElement] ?? [])
        .filter { attribute($0, kAXRoleAttribute) as? String == kAXMenuRole }
        .flatMap { attribute($0, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
        .compactMap { element in
            let values = attributes(element, [kAXRoleAttribute, kAXTitleAttribute, kAXEnabledAttribute])
            guard values[kAXRoleAttribute] as? String == kAXMenuItemRole else { return nil }
            return (element, values[kAXTitleAttribute] as? String, values[kAXEnabledAttribute] as? Bool != false)
        }
}
/// Chooses a pop-up button's option by its title, as a user would by opening the menu and picking it:
/// the item is pressed through its menu, opened first when the app builds the menu only on demand.
/// Returns whether the button then shows that option. An unknown title lists the options and leaves no menu open.
func choosePopUpOption(_ popUp: AXUIElement, title: String, pid: pid_t) async throws -> Bool {
    func titled(_ items: [(element: AXUIElement, title: String?, enabled: Bool)]) -> (element: AXUIElement, title: String?, enabled: Bool)? {
        let enabled = items.filter(\.enabled)
        if let exact = enabled.first(where: { $0.title == title }) { return exact }
        let folded = enabled.filter { $0.title?.compare(title, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame }
        return folded.count == 1 ? folded[0] : nil
    }
    func menuOpen() -> Bool {
        (attribute(popUp, kAXChildrenAttribute) as? [AXUIElement] ?? []).contains {
            attribute($0, kAXRoleAttribute) as? String == kAXMenuRole && (elementRect($0)?.height ?? 0) > 0
        }
    }
    // A menu this call left open (by pressing the button, or an item press that opened it) is closed
    // again; one already open when the call started is left as it was found.
    let wasOpen = menuOpen()
    func closeMenu() { if !wasOpen && menuOpen() { try? postKey(pid: pid, code: 53) } }
    var items = popUpMenuItems(popUp)
    var match = titled(items)
    // Apps that build or update the menu on demand list its real items only once it opens.
    if match == nil && !wasOpen {
        do {
            try performAXAction(popUp, kAXPressAction, press: true)
            for _ in 0..<20 {
                try checkCancellation()
                items = popUpMenuItems(popUp)
                match = titled(items)
                if match != nil { break }
                try await Task.sleep(for: .milliseconds(50))
            }
        } catch {
            closeMenu()
            throw error
        }
    }
    guard let item = match else {
        closeMenu()
        // The whole message stays well under the 2000-character limit a native error reply must meet.
        let options = items.compactMap(\.title).filter { !$0.isEmpty }.prefix(40).map { bounded($0, 80) }
        let listed = options.isEmpty ? "" : " Its options: \(bounded(options.joined(separator: " | "), 1200))."
        throw ComputerError("option_not_found", "The pop-up button has no enabled option titled \(bounded(title, 200)).\(listed) Observe the app again before choosing another.")
    }
    do {
        try performAXAction(item.element, kAXPressAction, press: true)
        try await completeMenuPress(item.element, pid: pid)
        for _ in 0..<10 {
            try checkCancellation()
            if (attribute(popUp, kAXValueAttribute) as? String ?? attribute(popUp, kAXTitleAttribute) as? String) == item.title { closeMenu(); return true }
            try await Task.sleep(for: .milliseconds(50))
        }
    } catch {
        closeMenu()
        throw error
    }
    closeMenu()
    return false
}
/// A menu item's keyboard shortcut in macOS notation, such as ⌥⌘N, so the agent can use real shortcuts.
/// The attributes `menuShortcut` reads, so a caller can fetch them in the same batched read as the item's role and title.
let MENU_SHORTCUT_ATTRIBUTES = ["AXMenuItemCmdChar", "AXMenuItemCmdModifiers"]
func menuShortcut(_ values: [String: CFTypeRef]) -> String? {
    guard let char = values["AXMenuItemCmdChar"] as? String, !char.isEmpty, char.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7f }) else { return nil }
    let modifiers = (values["AXMenuItemCmdModifiers"] as? NSNumber)?.intValue ?? 0
    var text = ""
    if modifiers & 4 != 0 { text += "⌃" }
    if modifiers & 2 != 0 { text += "⌥" }
    if modifiers & 1 != 0 { text += "⇧" }
    if modifiers & 8 == 0 { text += "⌘" }
    return text + char
}
func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
/// Reads several attributes in one Accessibility round trip instead of one per attribute; an attribute
/// the element lacks or fails to return is omitted, as `attribute` would return nil for it.
func attributes(_ element: AXUIElement, _ names: [String]) -> [String: CFTypeRef] {
    var raw: CFArray?
    let status = AXUIElementCopyMultipleAttributeValues(element, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &raw)
    guard status == .success, let values = raw as [AnyObject]?, values.count == names.count else {
        // Only an element that cannot answer a batched read is asked one attribute at a time; a
        // timeout or failure would only repeat once per attribute.
        guard [.attributeUnsupported, .illegalArgument, .notImplemented].contains(status) else { return [:] }
        return names.reduce(into: [:]) { result, name in result[name] = attribute(element, name) }
    }
    var result: [String: CFTypeRef] = [:]
    for (name, value) in zip(names, values) {
        if value is NSNull { continue }
        if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(unsafeBitCast(value, to: AXValue.self)) == .axError { continue }
        result[name] = value
    }
    return result
}
/// Elements bucketed by CFHash, so a walk's membership and parent lookups stay linear in its size.
struct ElementIndex {
    private var buckets: [CFHashCode: [(element: AXUIElement, id: String)]] = [:]
    private(set) var count = 0
    func id(of element: AXUIElement) -> String? { buckets[CFHash(element)]?.first { CFEqual($0.element, element) }?.id }
    mutating func insert(_ element: AXUIElement, id: String) { buckets[CFHash(element), default: []].append((element, id)); count += 1 }
}
let NODE_ATTRIBUTES = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute,
                       kAXHelpAttribute, kAXValueAttribute, kAXFocusedAttribute, kAXEnabledAttribute, kAXPositionAttribute, kAXSizeAttribute,
                       kAXSelectedAttribute, kAXExpandedAttribute, kAXDisclosingAttribute, kAXMenuItemMarkCharAttribute, kAXTitleUIElementAttribute]
func secure(_ element: AXUIElement) -> Bool {
    attribute(element, kAXSubroleAttribute) as? String == kAXSecureTextFieldSubrole
}
func requireNonSecure(_ element: AXUIElement) throws {
        var ancestor: AXUIElement? = element
        for _ in 0..<64 {
            try checkCancellation()
            guard let current = ancestor else { return }
            AXUIElementSetMessagingTimeout(current, 0.25)
            guard !secure(current) else { throw ComputerError("secure_element", "Secure input controls are unavailable to computer use.") }
            guard let parent = attribute(current, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return }
            ancestor = unsafeBitCast(parent, to: AXUIElement.self)
        }
        throw ComputerError("ancestry_unavailable", "Editor ancestry exceeds the safe traversal limit.")
}
func rectJSON(_ rect: CGRect) -> [String: Double] {
    ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
}
/// Whether keyboard focus is on `element` or an editor inside it, such as a combo box's field.
func holdsFocus(_ focused: CFTypeRef, _ element: AXUIElement) -> Bool {
    guard CFGetTypeID(focused) == AXUIElementGetTypeID() else { return false }
    var current: AXUIElement? = unsafeBitCast(focused, to: AXUIElement.self)
    for _ in 0..<8 {
        guard let candidate = current else { return false }
        if CFEqual(candidate, element) { return true }
        guard let parent = attribute(candidate, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return false }
        current = unsafeBitCast(parent, to: AXUIElement.self)
    }
    return false
}
/// Whether typed characters land as text: a text, combo, date or time control (`AXDateTimeArea` is an
/// NSDatePicker's field), or anything with an editable text selection. Buttons, lists and web areas take characters as commands instead.
func takesText(_ element: AXUIElement) -> Bool {
    if [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, kAXDateFieldRole, kAXTimeFieldRole, "AXDateTimeArea"].contains(attribute(element, kAXRoleAttribute) as? String ?? "") { return true }
    var settable: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(element, kAXSelectedTextRangeAttribute as CFString, &settable) == .success && settable.boolValue
}
/// The window holding `element`: the element itself when it is a window or sheet, which report no
/// window of their own, otherwise the window it reports. Controls of an open or save panel belong to
/// the panel's service process and report no window, so for them the nearest window or sheet among
/// their ancestors is used.
func containingWindow(_ element: AXUIElement) -> AXUIElement? {
    let windowRoles = [kAXWindowRole, kAXSheetRole]
    if windowRoles.contains(attribute(element, kAXRoleAttribute) as? String ?? "") { return element }
    if let raw = attribute(element, kAXWindowAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() {
        return unsafeBitCast(raw, to: AXUIElement.self)
    }
    var current = element
    for _ in 0..<64 {
        guard let raw = attribute(current, kAXParentAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        current = unsafeBitCast(raw, to: AXUIElement.self)
        if windowRoles.contains(attribute(current, kAXRoleAttribute) as? String ?? "") { return current }
    }
    return nil
}
/// Whether an element's label names what a step asked for: exactly, or without a menu item's shortcut,
/// or apart from case, accents and a caption's trailing colon.
func labelMatches(_ text: String, _ label: String) -> Bool {
    func title(_ text: String) -> String {
        guard let space = text.lastIndex(of: " "), let mark = text[text.index(after: space)...].first, "⌃⌥⇧⌘".contains(mark) else { return text }
        return String(text[..<space])
    }
    func folded(_ text: String) -> String {
        var trimmed = text.trimmingCharacters(in: .whitespaces)
        if trimmed.hasSuffix(":") { trimmed.removeLast() }
        return trimmed.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }
    let wanted = folded(label)
    return folded(text) == wanted || folded(title(text)) == wanted
}
/// A custom action's raw name ("Name:Move Up\nTarget:0x0\nSelector:(null)") is listed and requested by its title.
func actionName(_ raw: String) -> String {
    guard raw.hasPrefix("Name:") else { return raw }
    return String(raw.dropFirst(5).prefix { $0 != "\n" })
}
/// Closes the menu of a menu-bar item if it is still open, waiting briefly for a pressed item to close it first.
func closeMenu(of barItem: AXUIElement, pid: pid_t) async {
    func open() -> Bool {
        (attribute(barItem, kAXChildrenAttribute) as? [AXUIElement] ?? []).contains {
            attribute($0, kAXRoleAttribute) as? String == kAXMenuRole && (elementRect($0)?.height ?? 0) > 0
        }
    }
    for _ in 0..<6 {
        guard open() else { return }
        try? await Task.sleep(for: .milliseconds(50))
    }
    // Escape closes one level of open menus, so an open submenu takes a second.
    for _ in 0..<3 where open() {
        try? postKey(pid: pid, code: 53)
        try? await Task.sleep(for: .milliseconds(50))
    }
}
/// The nearest ancestor of `element` with this role.
func ancestor(of element: AXUIElement, role: String) -> AXUIElement? {
    var current = element
    for _ in 0..<16 {
        guard let raw = attribute(current, kAXParentAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
        current = unsafeBitCast(raw, to: AXUIElement.self)
        if attribute(current, kAXRoleAttribute) as? String == role { return current }
    }
    return nil
}
/// Whether a pointer click at the element's center would land on it, for standing in for an action it refused.
func pointerLands(on element: AXUIElement) -> Bool {
    guard let frame = elementRect(element), frame.width > 0, frame.height > 0, let hit = elementAtPoint(CGPoint(x: frame.midX, y: frame.midY)) else { return false }
    return isSelfOrDescendant(hit, of: element)
}
/// Whether `element` is `ancestor` or sits inside it.
func isSelfOrDescendant(_ element: AXUIElement, of ancestor: AXUIElement) -> Bool {
    var current: AXUIElement? = element
    for _ in 0..<32 {
        guard let node = current else { return false }
        if CFEqual(node, ancestor) { return true }
        current = attribute(node, kAXParentAttribute).flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? unsafeBitCast($0, to: AXUIElement.self) : nil }
    }
    return false
}
/// The element that holds the app's keyboard focus, for text sent without an elementId.
func focusedElement(pid: pid_t) throws -> AXUIElement {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.25)
    guard let raw = attribute(root, kAXFocusedUIElementAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() else {
        throw ComputerError("element_unavailable", "Nothing in this app holds keyboard focus; give the elementId of the field to type into.")
    }
    let element = unsafeBitCast(raw, to: AXUIElement.self)
    try requireNonSecure(element)
    return element
}
func axActions(_ element: AXUIElement) -> [String] {
    var names: CFArray?
    return AXUIElementCopyActionNames(element, &names) == .success ? names as? [String] ?? [] : []
}
func elementRect(_ element: AXUIElement) -> CGRect? {
    axRect(position: attribute(element, kAXPositionAttribute), size: attribute(element, kAXSizeAttribute))
}
func axRect(position rawPosition: CFTypeRef?, size rawSize: CFTypeRef?) -> CGRect? {
    guard let rawPosition, CFGetTypeID(rawPosition) == AXValueGetTypeID(),
          let rawSize, CFGetTypeID(rawSize) == AXValueGetTypeID() else { return nil }
    var position = CGPoint.zero; var size = CGSize.zero
    guard AXValueGetValue(unsafeBitCast(rawPosition, to: AXValue.self), .cgPoint, &position),
          AXValueGetValue(unsafeBitCast(rawSize, to: AXValue.self), .cgSize, &size),
          // Some apps report hidden elements at infinity (Maps does once its search field has focus); such an element has no usable frame.
          [position.x, position.y, size.width, size.height].allSatisfy(\.isFinite) else { return nil }
    return CGRect(origin: position, size: size)
}
/// The processes that show macOS permission, downloaded-software and administrator-password prompts, lowercased.
/// Their prompts stay above every app, so activating another app does not uncover it.
let SYSTEM_PROMPT_APPS: Set<String> = ["com.apple.usernotificationcenter", "com.apple.coreservices.uiagent", "com.apple.securityagent"]
/// Apps computer use never operates, lowercased: macOS security settings, password managers, apps whose
/// primary purpose is running shell commands or scripts (terminals, Script Editor, Automator, Shortcuts),
/// since shell access goes through the Terminal tool's own opt-in, disk, process and installer utilities,
/// and `SYSTEM_PROMPT_APPS`. Apps that merely embed a terminal, such as editors, stay usable.
let PROTECTED_APPS: Set<String> = SYSTEM_PROMPT_APPS.union([
    "com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.passwords",
    "com.1password.1password", "com.agilebits.onepassword7", "com.agilebits.onepassword-osx", "com.bitwarden.desktop",
    "org.keepassxc.keepassxc", "com.lastpass.lastpass", "in.sinew.enpass-desktop", "me.proton.pass.electron",
    "com.markmcguill.strongbox", "com.markmcguill.strongbox.mac",
    "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "com.mitchellh.ghostty",
    "net.kovidgoyal.kitty", "org.alacritty", "com.github.wez.wezterm", "co.zeit.hyper", "org.tabby",
    "com.apple.scripteditor2", "com.apple.automator", "com.apple.shortcuts",
    // Erasing disks, ending any process and installing system software.
    "com.apple.diskutility", "com.apple.activitymonitor", "com.apple.installer", "com.apple.migrateassistant",
    "com.apple.bootcampassistant", "com.apple.directoryutility",
])
/// Whether computer use refuses an app: Sim's own apps and `PROTECTED_APPS`. Bundle identifiers match
/// case-insensitively in Launch Services.
func isProtectedApp(_ bundle: String) -> Bool {
    let key = bundle.lowercased()
    return key == Bundle.main.bundleIdentifier?.lowercased() || key.hasPrefix("com.simstudio.") || key.hasPrefix("ai.sim.desktop") || PROTECTED_APPS.contains(key)
}
func appFor(_ bundleId: String?, launch: Bool = false) async throws -> NSRunningApplication {
    let bundle = try required(bundleId, "bundleId")
    guard !isProtectedApp(bundle) else {
        throw ComputerError("protected_app", "Computer use does not operate Sim, System Settings, password managers, terminals, scripting apps, disk, process or installer utilities, or macOS permission and password prompts; do shell work with a terminal tool if you have one, and ask the user for anything else.")
    }
    var apps: [NSRunningApplication] = []
    // For a moment after any process starts or exits, macOS can leave a running app out of this list.
    for attempt in 0..<6 {
        if attempt > 0 { try await Task.sleep(for: .milliseconds(50)) }
        apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).filter { !$0.isTerminated }
        if !apps.isEmpty { break }
    }
    if apps.isEmpty && launch {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else { throw ComputerError("app_unavailable", "No installed app matches this bundle ID.") }
        let configuration = NSWorkspace.OpenConfiguration(); configuration.activates = false
        let app = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
        guard app.bundleIdentifier == bundle, !app.isTerminated else { throw ComputerError("app_identity_mismatch", "Launched app identity does not match the requested bundle ID.") }
        // Apps built on Electron or Catalyst take several seconds to show their first window; wait for
        // one an observation can target rather than failing the read the agent will only repeat.
        var windowReady = false
        for _ in 0..<80 {
            try checkCancellation()
            if hasObservableWindow(app.processIdentifier) { windowReady = true; break }
            guard !app.isTerminated else { throw ComputerError("app_unavailable", "App exited while opening its window.") }
            try await Task.sleep(for: .milliseconds(100))
        }
        guard windowReady else { throw ComputerError("app_window_unavailable", "The app has not opened an accessible window yet. Observe it again after the window appears.") }
        apps = [app]
    }
    guard apps.count == 1, let app = apps.first else {
        throw ComputerError("app_unavailable", "Expected exactly one running app matching the bundle ID.")
    }
    guard app.processIdentifier != getppid() else { throw ComputerError("protected_app", "Computer use cannot control the desktop process that hosts its permission controls.") }
    return app
}
func requireAccessibility() throws {
    guard AXIsProcessTrusted() else { throw ComputerError("accessibility_permission_required", "Enable Accessibility for Mothership in System Settings, then retry.") }
}
/// The app's window-list entries at document, floating and panel levels. Calendar's event inspector is a
/// panel-level window, so it must be observable; the Dock level and above (menus, status items,
/// overlays) holds no app window.
func windowsFor(_ pid: pid_t) -> [[String: Any]] {
    guard let entries = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
    let dockLevel = Int(CGWindowLevelForKey(.dockWindow))
    return entries.filter { entry in
        guard (entry[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid, let layer = entry[kCGWindowLayer as String] as? Int else { return false }
        return layer >= 0 && layer < dockLevel
    }
}
func windowBounds(_ entry: [String: Any]) -> CGRect? {
    (entry[kCGWindowBounds as String] as? [String: Any]).flatMap { CGRect(dictionaryRepresentation: $0 as CFDictionary) }
}
/// Whether the front window at a global point belongs to `pid`. The app's own windows count at every level, Finder's
/// desktop icons included; another app's count below the Dock level, above which the system keeps full-screen
/// click-through windows, and as menus. Windows below level 0, such as the wallpaper, count only for their own app.
func showsApp(_ pid: pid_t, at point: CGPoint) -> Bool {
    guard let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return false }
    let dockLevel = Int(CGWindowLevelForKey(.dockWindow)), menuLevel = Int(CGWindowLevelForKey(.popUpMenuWindow))
    let front = entries.first { entry in
        guard let owner = (entry[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value, let layer = entry[kCGWindowLayer as String] as? Int,
              owner == pid || (0..<dockLevel).contains(layer) || layer == menuLevel, (entry[kCGWindowAlpha as String] as? NSNumber)?.doubleValue != 0 else { return false }
        return windowBounds(entry)?.contains(point) == true
    }
    return (front?[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid
}
/// Whether the app has a window an observation can list: an Accessibility window whose frame matches
/// one of its window-list entries, the match `get_app_state` uses. A minimized window counts, since it
/// is listed and `activate_app` can bring it forward.
func hasObservableWindow(_ pid: pid_t) -> Bool {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.1)
    guard let windows = attribute(root, kAXWindowsAttribute) as? [AXUIElement] else { return false }
    let frames = windows.compactMap { window -> CGRect? in
        AXUIElementSetMessagingTimeout(window, 0.1)
        return elementRect(window)
    }
    return windowsFor(pid).contains { entry in
        guard let rect = windowBounds(entry), rect.width > 0, rect.height > 0 else { return false }
        return frames.contains(rect)
    }
}
func windowRect(_ id: String?, pid: pid_t) throws -> CGRect {
    let id = try required(id, "windowId")
    guard let number = UInt32(id), let entry = windowsFor(pid).first(where: { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == number }),
          let rect = windowBounds(entry), rect.width > 0, rect.height > 0 else {
        throw ComputerError("window_unavailable", "Window no longer belongs to the selected app; observe again.")
    }
    return rect
}
struct AXTraversalEntry<Element> {
    let element: Element
    let parent: Element?
    let depth: Int
    let menu: Bool
    let priority: Bool
}
struct AXTraversalQueue<Element> {
    private var priority: [AXTraversalEntry<Element>] = []
    private var content: [AXTraversalEntry<Element>] = []
    private var menus: [AXTraversalEntry<Element>] = []
    private var priorityIndex = 0
    private var contentIndex = 0
    private var menuIndex = 0
    private(set) var truncated = false
    let limit: Int
    init(limit: Int) { self.limit = limit }
    mutating func append(_ entry: AXTraversalEntry<Element>) {
        guard priority.count + content.count + menus.count < limit else { truncated = true; return }
        if entry.priority { priority.append(entry) }
        else if entry.menu { menus.append(entry) }
        else { content.append(entry) }
    }
    mutating func next() -> AXTraversalEntry<Element>? {
        if priorityIndex < priority.count { defer { priorityIndex += 1 }; return priority[priorityIndex] }
        if contentIndex < content.count { defer { contentIndex += 1 }; return content[contentIndex] }
        if menuIndex < menus.count { defer { menuIndex += 1 }; return menus[menuIndex] }
        return nil
    }
    var hasPending: Bool { contentPending || menuIndex < menus.count }
    /// Whether entries outside closed menus are still unread.
    var contentPending: Bool { priorityIndex < priority.count || contentIndex < content.count }
}
func pagedElements(_ element: AXUIElement, name: String, limit: Int) -> ([AXUIElement], Bool) {
    var count = 0
    guard AXUIElementGetAttributeValueCount(element, name as CFString, &count) == .success, count > 0 else { return ([], false) }
    var values: CFArray?
    guard AXUIElementCopyAttributeValues(element, name as CFString, 0, min(count, limit), &values) == .success else { return ([], true) }
    return (values as? [AXUIElement] ?? [], count > limit)
}
func ancestorPath(_ element: AXUIElement, to root: AXUIElement) throws -> [AXUIElement]? {
    var path: [AXUIElement] = []
    var current = element
    for _ in 0..<64 {
        try checkCancellation()
        AXUIElementSetMessagingTimeout(current, 0.1)
        guard !path.contains(where: { CFEqual($0, current) }) else { return nil }
        path.append(current)
        if CFEqual(current, root) { return path.reversed() }
        guard let parent = attribute(current, kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return nil }
        current = unsafeBitCast(parent, to: AXUIElement.self)
    }
    return nil
}
final class Snapshot {
    let id = UUID().uuidString
    let pid: pid_t
    let launchDate: Date?
    let created = Date()
    var elements: [String: AXUIElement] = [:]
    var windowFrames: [String: CGRect] = [:]
    /// The Accessibility window behind each observed windowId, so input checks compare identity, not
    /// just bounds that two windows can share.
    var windowElements: [String: AXUIElement] = [:]
    /// The window this observation selected; coordinate input without a windowId targets it.
    var selectedWindowId: String?
    var nodes: [[String: Any]] = []
    var truncated = false
    /// Whether the read left out anything outside closed menus, so a label found once may not be unique.
    var contentTruncated = false
    /// Every element this app session has been given an id, so the same element keeps its id across observations.
    private(set) var index = ElementIndex()
    private(set) var nextOrdinal: Int
    /// Reuses `previous`'s ids when it observed the same process instance and new ids continue from
    /// `nextOrdinal`, which the driver keeps per process so ids never repeat while it runs.
    init(app: NSRunningApplication, previous: Snapshot? = nil, nextOrdinal: Int = 0) {
        pid = app.processIdentifier; launchDate = app.launchDate; self.nextOrdinal = nextOrdinal
        // One read adds at most 2,000 elements, so the carried index stays within 20,000; past that the next read starts fresh.
        if let previous, previous.pid == pid, previous.launchDate == launchDate, previous.index.count <= 18_000 {
            index = previous.index
        }
    }
    func read(preferredWindowFrame: CGRect? = nil) async throws {
        try requireAccessibility()
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 0.25)
        // Electron documents this attribute for external assistive technology.
        // Unsupported applications simply return attributeUnsupported; no OS permission is changed.
        if attribute(root, "AXManualAccessibility") as? Bool != true,
           AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success {
            try await Task.sleep(for: .milliseconds(100))
            try checkCancellation()
        }
        var queue = AXTraversalQueue<AXUIElement>(limit: 4000)
        queue.append(AXTraversalEntry(element: root, parent: nil, depth: 0, menu: false, priority: true))
        let (windows, windowsTruncated) = pagedElements(root, name: kAXWindowsAttribute, limit: 100)
        truncated = windowsTruncated
        contentTruncated = windowsTruncated
        var preferredWindow = windows.first
        if let preferredWindowFrame { preferredWindow = windows.first { elementRect($0) == preferredWindowFrame } }
        else if let raw = attribute(root, kAXFocusedWindowAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() { preferredWindow = unsafeBitCast(raw, to: AXUIElement.self) }
        var paths: [[AXUIElement]] = []
        if let preferredWindow, let path = try ancestorPath(preferredWindow, to: root) { paths.append(path) }
        if let raw = attribute(root, kAXFocusedUIElementAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID(),
           let path = try ancestorPath(unsafeBitCast(raw, to: AXUIElement.self), to: root),
           preferredWindow == nil || path.contains(where: { CFEqual($0, preferredWindow!) }) {
            paths.append(path)
        }
        for path in paths {
            for (depth, element) in path.enumerated() {
                // Do not seed descendants of a secure input through the focused-element shortcut.
                if secure(element) { break }
                queue.append(AXTraversalEntry(element: element, parent: depth == 0 ? nil : path[depth - 1], depth: depth, menu: false, priority: true))
            }
        }
        // The menu bar's titles and any open menu come before window content, which can exhaust the budget.
        let mainMenuBar = attribute(root, kAXMenuBarAttribute).flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? unsafeBitCast($0, to: AXUIElement.self) : nil }
        if let mainMenuBar { queue.append(AXTraversalEntry(element: mainMenuBar, parent: root, depth: 1, menu: false, priority: true)) }
        var menuCount = 0
        var seen = ElementIndex()
        while nodes.count < 2000 && Date().timeIntervalSince(created) < 8, let entry = queue.next() {
            try checkCancellation()
            let element = entry.element
            AXUIElementSetMessagingTimeout(element, 0.25)
            if seen.id(of: element) != nil { continue }
            let values = attributes(element, NODE_ATTRIBUTES)
            let role = values[kAXRoleAttribute] as? String ?? "AXUnknown"
            let isMenu = entry.menu || [kAXMenuBarRole, kAXMenuRole, kAXMenuItemRole, kAXMenuBarItemRole].contains(role)
            if role == kAXMenuItemRole && !entry.menu && !entry.priority {
                queue.append(AXTraversalEntry(element: element, parent: entry.parent, depth: entry.depth, menu: true, priority: false)); continue
            }
            // Closed menus past the cap hide no content: opening a menu lists its items as priority entries.
            if isMenu && !entry.priority {
                guard menuCount < 80 else { continue }
                menuCount += 1
            }
            let id = register(element)
            seen.insert(element, id: id)
            var node: [String: Any] = ["elementId": id, "role": role, "actions": [String]()]
            if let parent = entry.parent, let parentID = seen.id(of: parent) { node["parentId"] = parentID }
            let isSecure = values[kAXSubroleAttribute] as? String == kAXSecureTextFieldSubrole
            var labels = [kAXTitleAttribute, kAXDescriptionAttribute].compactMap { values[$0] as? String }.filter { !$0.isEmpty }
            // A field captioned by separate text, such as a save sheet's "Save As:", is named by that caption.
            if labels.isEmpty, let raw = values[kAXTitleUIElementAttribute], CFGetTypeID(raw) == AXUIElementGetTypeID() {
                let caption = unsafeBitCast(raw, to: AXUIElement.self)
                AXUIElementSetMessagingTimeout(caption, 0.25)
                if let text = attribute(caption, kAXValueAttribute) as? String ?? attribute(caption, kAXTitleAttribute) as? String, !text.isEmpty { labels = [text] }
            }
            if labels.isEmpty { labels = [kAXPlaceholderValueAttribute, kAXHelpAttribute].compactMap { values[$0] as? String }.filter { !$0.isEmpty } }
            if role == kAXMenuItemRole, let shortcut = menuShortcut(attributes(element, MENU_SHORTCUT_ATTRIBUTES)) { labels.append(shortcut) }
            if !isSecure, !labels.isEmpty { node["label"] = bounded(labels.joined(separator: " "), 1024) }
            if !isSecure, let raw = values[kAXValueAttribute] {
                if let value = raw as? String { node["value"] = boundedEnds(value, 2048) }
                else if let value = raw as? NSNumber { node["value"] = value.stringValue }
            }
            if !isSecure {
                if let focused = values[kAXFocusedAttribute] as? Bool { node["focused"] = focused }
                var writable: DarwinBoolean = false
                let writableValue = [kAXTextAreaRole, kAXTextFieldRole].contains(role)
                    && AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &writable) == .success && writable.boolValue
                node["editable"] = writableValue
                if let placeholder = values[kAXPlaceholderValueAttribute] as? String { node["placeholder"] = bounded(placeholder, 1024) }
            }
            if let enabled = values[kAXEnabledAttribute] as? Bool { node["enabled"] = enabled }
            // Selection, disclosure and menu check marks: what focus alone cannot say about rows, tabs and toggles.
            // Menus report their hover highlight and open title as selected; their open state shows as an on-screen frame.
            if !isMenu, values[kAXSelectedAttribute] as? Bool == true { node["selected"] = true }
            // Only expanded is news: leaf rows and closed pop-ups report false too, and menus show their open
            // state as an on-screen frame. A collapsed row's disclosure triangle carries its own value.
            if !isMenu, values[kAXExpandedAttribute] as? Bool == true || values[kAXDisclosingAttribute] as? Bool == true { node["expanded"] = true }
            // A dash marks a mixed state, not a checked one.
            if role == kAXMenuItemRole, let mark = values[kAXMenuItemMarkCharAttribute] as? String, !mark.isEmpty, !["-", "\u{2013}", "\u{2212}"].contains(mark) { node["checked"] = true }
            if let rect = axRect(position: values[kAXPositionAttribute], size: values[kAXSizeAttribute]) { node.merge(rectJSON(rect)) { _, new in new } }
            var actions: CFArray?
            if AXUIElementCopyActionNames(element, &actions) == .success {
                var seen = Set<String>()
                node["actions"] = (actions as? [String] ?? []).map(actionName).filter { seen.insert($0).inserted }.prefix(128).map { bounded($0, 128) }
            }
            nodes.append(node)
            if role == kAXWindowRole, let preferredWindow, !CFEqual(element, preferredWindow) { continue }
            if !isSecure, entry.depth < 64 {
                let (children, childrenTruncated) = pagedElements(element, name: kAXChildrenAttribute, limit: 500)
                truncated = truncated || childrenTruncated
                if childrenTruncated && !entry.menu && role != kAXMenuRole { contentTruncated = true }
                // An open menu's items and their submenus come first; a closed menu (no height) keeps its items last.
                let openMenu = role == kAXMenuRole ? (elementRect(element)?.height ?? 0) > 0 : isMenu && entry.priority
                let deferChildren = !openMenu && (entry.menu || role == kAXMenuRole)
                // The main menu bar's first item is the Apple menu, which computer use never operates; the
                // menu-bar extras (status items) keep all of theirs.
                let skipsAppleMenu = role == kAXMenuBarRole && mainMenuBar.map { CFEqual($0, element) } == true
                for child in skipsAppleMenu ? Array(children.dropFirst()) : children {
                    queue.append(AXTraversalEntry(element: child, parent: element, depth: entry.depth + 1, menu: deferChildren, priority: openMenu))
                }
            } else if entry.depth >= 64 { truncated = true; if !entry.menu { contentTruncated = true } }
        }
        if queue.hasPending || queue.truncated { truncated = true }
        if queue.contentPending || queue.truncated { contentTruncated = true }
    }
    /// The observed windowId whose window holds `element`; a sheet counts as the window it is attached to.
    func windowId(holding element: AXUIElement) -> String? {
        guard var window = containingWindow(element) else { return nil }
        if attribute(window, kAXRoleAttribute) as? String == kAXSheetRole { guard let owner = sheetOwner(window) else { return nil }; window = owner }
        return windowElements.first { CFEqual($0.value, window) }?.key
    }
    func observedWindows() -> [(element: AXUIElement, frame: CGRect)] {
        windowFrames.compactMap { id, frame in windowElements[id].map { ($0, frame) } }
    }
    /// The id of the element a batch step names by label: the one enabled element on screen with that label
    /// (a menu item's without its shortcut), narrowed by role. With role AXMenuItem an item of a closed menu
    /// counts too, looked up in the app's menus directly so an item the observation left out for space is
    /// counted as well. A failure returned rather than thrown is one that UI still appearing can resolve.
    func element(labelled label: String, role: String?, before deadline: Date) throws -> Result<String, ComputerError> {
        let described = "labelled \"\(bounded(label, 200))\"" + (role.map { " with role \(bounded($0, 64))" } ?? "")
        let onScreen = nodes.filter { node in
            node["enabled"] as? Bool != false && (role == nil || node["role"] as? String == role) && (node["label"] as? String).map { labelMatches($0, label) } == true
                && (node["width"] as? Double ?? 0) > 0 && (node["height"] as? Double ?? 0) > 0
        }
        // Only a step that asks for a menu item reaches closed menus, so a label meant for a button that has
        // not appeared yet never runs a menu command of the same name.
        if onScreen.isEmpty, role == kAXMenuItemRole {
            // An app that does not own the menu bar accepts a press on a closed menu's item but does not run it.
            guard NSWorkspace.shared.menuBarOwningApplication?.processIdentifier == pid else {
                return .failure(ComputerError("element_unavailable", "No open menu has an item \(described), and an app runs commands from its closed menus only while it is in front: retry the batch with activateFirst: true."))
            }
            let items = try menuItems(labelled: label, before: deadline)
            if items.count == 1 { return .success(register(items[0])) }
            if items.count > 1 { throw ComputerError("element_unavailable", "\(items.count) menu items are \(described); observe the app and use an elementId.") }
        }
        guard !onScreen.isEmpty else { return .failure(ComputerError("element_unavailable", "No enabled element is \(described). Observe the app to see what is on screen.")) }
        guard onScreen.count == 1, let id = onScreen[0]["elementId"] as? String else {
            throw ComputerError("element_unavailable", "\(onScreen.count) elements are \(described); give a role, or observe the app and use an elementId.")
        }
        // A partial read may have left out another element with the same label.
        guard !contentTruncated else {
            throw ComputerError("element_unavailable", "The app has more on screen than one observation reads, so the element \(described) may not be the only one; observe the app and use an elementId.")
        }
        return .success(id)
    }
    /// The app's menu items with this label, searched through every menu, open or closed, except the Apple
    /// menu (Lock Screen, Log Out and Restart run without asking). A closed menu's items report the enabled
    /// state of the last time they were shown, so it is not a filter here: the app checks the item when pressed.
    func menuItems(labelled label: String, before deadline: Date) throws -> [AXUIElement] {
        let root = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(root, 0.25)
        guard let raw = attribute(root, kAXMenuBarAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return [] }
        var queue = [unsafeBitCast(raw, to: AXUIElement.self)], next = 0, found: [AXUIElement] = []
        while next < queue.count && next < 3000 {
            if next % 100 == 0 { try checkCancellation() }
            guard Date() < deadline else { throw ComputerError("element_unavailable", "The batch ran out of time looking through the app's menus for \(bounded(label, 200)).") }
            let element = queue[next]; next += 1
            AXUIElementSetMessagingTimeout(element, 0.25)
            let values = attributes(element, [kAXRoleAttribute, kAXTitleAttribute] + MENU_SHORTCUT_ATTRIBUTES)
            if values[kAXRoleAttribute] as? String == kAXMenuItemRole,
               let title = values[kAXTitleAttribute] as? String, !title.isEmpty,
               labelMatches(title, label) || menuShortcut(values).map({ labelMatches(title + " " + $0, label) }) == true {
                found.append(element)
            }
            let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
            // The menu bar's first item is the Apple menu.
            queue.append(contentsOf: next == 1 ? Array(children.dropFirst()) : children)
        }
        guard next >= queue.count else {
            throw ComputerError("element_unavailable", "The app has too many menu items to check that one is \(bounded(label, 200)); observe the app and use an elementId.")
        }
        return found
    }
    /// An element found outside the observation gets this snapshot's id for it, so later reads keep it.
    func register(_ element: AXUIElement) -> String {
        let id: String
        if let known = index.id(of: element) { id = known } else {
            id = "e\(nextOrdinal)"; nextOrdinal += 1; index.insert(element, id: id)
        }
        elements[id] = element
        return id
    }
    func element(_ id: String?) throws -> AXUIElement {
        let id = try required(id, "elementId")
        guard let element = elements[id], attribute(element, kAXRoleAttribute) != nil else { throw ComputerError("stale_element", "Element is stale; observe the app again.") }
        try requireNonSecure(element)
        try requirePermittedControl(element, pid: pid)
        return element
    }
}
/// The app's Apple menu: the first item of its menu bar.
func appleMenuBarItem(pid: pid_t) -> AXUIElement? {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.25)
    guard let raw = attribute(root, kAXMenuBarAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
    let bar = unsafeBitCast(raw, to: AXUIElement.self)
    AXUIElementSetMessagingTimeout(bar, 0.25)
    return (attribute(bar, kAXChildrenAttribute) as? [AXUIElement])?.first
}
/// Whether a menu or menu-bar item belongs to the Apple menu (Lock Screen, Log Out and Restart run without asking).
/// Only menus and menu items stand between a menu-bar command and its bar item, so an item under anything else,
/// such as a pop-up button or a web page's group, is not in it. One whose ancestry cannot be read counts as in it.
func inAppleMenu(_ item: AXUIElement, pid: pid_t) -> Bool {
    var current = item
    for _ in 0..<16 {
        let values = attributes(current, [kAXRoleAttribute, kAXParentAttribute])
        guard let role = values[kAXRoleAttribute] as? String else { return true }
        guard [kAXMenuBarItemRole, kAXMenuRole, kAXMenuItemRole].contains(role) else { return false }
        if role != kAXMenuBarItemRole, let parent = values[kAXParentAttribute], CFGetTypeID(parent) == AXUIElementGetTypeID() {
            current = unsafeBitCast(parent, to: AXUIElement.self)
            continue
        }
        if role == kAXMenuItemRole { return true }
        // An app without a menu bar of its own, which lives in the menu-bar extras, has no Apple menu; a regular
        // app whose menu bar cannot be read is treated as if the item were in it.
        guard let apple = appleMenuBarItem(pid: pid) else { return NSRunningApplication(processIdentifier: pid)?.activationPolicy == .regular }
        if role == kAXMenuBarItemRole { return CFEqual(apple, current) }
        // A context menu can report no parent, which looks the same as a failed read, so compare the menu itself.
        guard let menus = attribute(apple, kAXChildrenAttribute) as? [AXUIElement] else { return true }
        return menus.contains { CFEqual($0, current) }
    }
    return true
}
/// Whether the app is Finder or the Dock, whose commands empty the Trash or delete without it, which nothing undoes.
func ownsTrash(_ pid: pid_t) -> Bool {
    NSRunningApplication(processIdentifier: pid)?.bundleIdentifier.map { ["com.apple.finder", "com.apple.dock"].contains($0.lowercased()) } == true
}
func permanentDeleteRefused() -> ComputerError {
    ComputerError("protected_control", "Computer use does not empty the Trash or delete files immediately; move them to the Trash, and ask the user to empty it.")
}
/// Those commands' titles, without a trailing ellipsis. Finder's menu items are also known by their shortcut,
/// Delete with Command and Shift or Option, which holds in every language; buttons and context menus have only a title.
/// A Delete button is the alert's for an item that cannot go to the Trash, such as one on a network volume.
let PERMANENT_DELETE_TITLES: Set<String> = ["empty trash", "empty bin", "delete immediately", "empty"]
/// Refuses the controls computer use never operates: the Apple menu, and the Trash owners' permanent deletes.
/// Elements actions name and points they aim at pass here, so this covers Apple-menu items an observation
/// listed anyway, such as those of an open, focused Apple menu. An element whose role cannot be read is refused.
/// Moving items to the Trash stays available.
func requirePermittedControl(_ element: AXUIElement, pid: pid_t) throws {
    let values = attributes(element, [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, "AXMenuItemCmdVirtualKey"] + MENU_SHORTCUT_ATTRIBUTES)
    guard let role = values[kAXRoleAttribute] as? String else {
        throw ComputerError("element_unavailable", "The app did not say what this targets, so nothing was sent; observe the app again.")
    }
    if role == kAXMenuItemRole || role == kAXMenuBarItemRole, inAppleMenu(element, pid: pid) {
        throw ComputerError("protected_control", "Computer use does not operate the Apple menu (Restart, Shut Down, Log Out, Lock Screen); ask the user.")
    }
    guard role == kAXMenuItemRole || role == kAXButtonRole, ownsTrash(pid) else { return }
    let key = (values["AXMenuItemCmdVirtualKey"] as? NSNumber)?.intValue
    let modifiers = (values["AXMenuItemCmdModifiers"] as? NSNumber)?.intValue ?? 0
    // Delete, by key code or by the control character Cocoa reports for it. Modifier bits: 1 Shift, 2 Option,
    // 8 no Command. Plain Command-Delete is Move to Trash.
    let deleteKey = key == 51 || key == 117 || ["\u{8}", "\u{7f}"].contains(values["AXMenuItemCmdChar"] as? String ?? "")
    let deletesShortcut = deleteKey && modifiers & 8 == 0 && modifiers & 3 != 0
    let titles = [kAXTitleAttribute, kAXDescriptionAttribute].compactMap { values[$0] as? String }
        .map { $0.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "…. ")) }
    if deletesShortcut || titles.contains(where: { PERMANENT_DELETE_TITLES.contains($0) || (role == kAXButtonRole && $0 == "delete") }) { throw permanentDeleteRefused() }
}
func requireObservedFrame(_ observed: CGRect, current: CGRect) throws {
    guard observed == current else { throw ComputerError("stale_window", "Window geometry no longer matches this observation; observe again.") }
}
@available(macOS 14.0, *)
func screenshot(pid: pid_t, windowID: String, observedFrame: CGRect) async throws -> [String: Any] {
    guard CGPreflightScreenCaptureAccess() else { throw ComputerError("screen_capture_permission_required", "Enable Screen Recording for Mothership in System Settings, then retry.") }
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    guard let number = UInt32(windowID), let window = content.windows.first(where: { $0.windowID == number && $0.owningApplication?.processID == pid }) else { throw ComputerError("window_unavailable", "Selected window is unavailable for capture.") }
    let frame = try windowRect(windowID, pid: pid)
    try requireObservedFrame(observedFrame, current: frame)
    guard window.frame == frame else { throw ComputerError("stale_window", "Window moved before capture; observe again.") }
    // A window on one display is captured as that region of the display with the app's other windows over
    // it (popovers, menus, panels), cropped to the window frame, so the image keeps the window's geometry.
    // A display region shows only what is on screen, so on macOS 26 a hidden or off-Space window is captured on its own.
    var onDisplay = true
    if #available(macOS 26.0, *) { onDisplay = window.isOnScreen }
    let display = onDisplay ? content.displays.first(where: { $0.frame.contains(frame) }) : nil
    let config = SCStreamConfiguration()
    config.showsCursor = false
    config.scalesToFit = true
    let image: CGImage
    if let display {
        let appWindows = content.windows.filter { $0.owningApplication?.processID == pid && $0.isOnScreen && $0.frame.intersects(frame) }
        let filter = SCContentFilter(display: display, including: appWindows.contains(where: { $0.windowID == window.windowID }) ? appWindows : [window])
        let scale = min(CGFloat(filter.pointPixelScale), 1600 / max(frame.width, frame.height, 1))
        config.width = max(1, Int(frame.width * scale)); config.height = max(1, Int(frame.height * scale))
        config.sourceRect = CGRect(x: frame.minX - display.frame.minX, y: frame.minY - display.frame.minY, width: frame.width, height: frame.height)
        config.ignoreShadowsDisplay = true
        image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
    } else if #available(macOS 26.0, *) {
        // A window spanning displays is captured alone: child windows would widen the capture beyond its frame.
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let scale = min(CGFloat(filter.pointPixelScale), 1600 / max(frame.width, frame.height, 1))
        config.width = max(1, Int(frame.width * scale)); config.height = max(1, Int(frame.height * scale))
        let screenshotConfig = SCScreenshotConfiguration()
        screenshotConfig.width = config.width; screenshotConfig.height = config.height
        screenshotConfig.showsCursor = false; screenshotConfig.ignoreShadows = true
        screenshotConfig.includeChildWindows = false
        let output = try await SCScreenshotManager.captureScreenshot(contentFilter: filter, configuration: screenshotConfig)
        guard let captured = output.sdrImage else { throw ComputerError("capture_failed", "Screenshot did not contain an SDR image.") }
        image = captured
    } else {
        throw ComputerError("capture_geometry_unavailable", "On this macOS version the selected window must fit within one display for a correctly aligned screenshot.")
    }
    try requireObservedFrame(observedFrame, current: windowRect(windowID, pid: pid))
    guard image.width == config.width, image.height == config.height else { throw ComputerError("stale_window", "Window geometry changed during capture; observe again.") }
    guard let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]), data.count <= 8 * 1024 * 1024 else { throw ComputerError("capture_failed", "Screenshot encoding exceeded the allowed size.") }
    return ["base64": data.base64EncodedString(), "mimeType": "image/png", "width": image.width, "height": image.height]
}
/// A parsed `press_key` chord. `name` is the logical key (a lowercased character, or a named key such as
/// "tab"), so checks like select-all read what was asked for rather than a layout-dependent key code.
struct KeyChord: Equatable {
    let code: CGKeyCode
    let flags: CGEventFlags
    let name: String
    var isSelectAll: Bool { name == "a" && flags == .maskCommand }
}
/// Key positions on a US ANSI keyboard: the codes of named keys, and the fallback for a character the current layout cannot type.
let ANSI_KEY_CODES: [String: CGKeyCode] = ["a":0,"s":1,"d":2,"f":3,"h":4,"g":5,"z":6,"x":7,"c":8,"v":9,"b":11,"q":12,"w":13,"e":14,"r":15,"y":16,"t":17,"1":18,"2":19,"3":20,"4":21,"6":22,"5":23,"9":25,"7":26,"8":28,"0":29,"=":24,"-":27,"]":30,"[":33,"o":31,"u":32,"i":34,"p":35,"return":36,"enter":36,"l":37,"j":38,"'":39,";":41,"\\":42,",":43,"/":44,".":47,"`":50,"k":40,"n":45,"m":46,"tab":48,"space":49,"backspace":51,"escape":53,"delete":117,"left":123,"right":124,"down":125,"up":126,"home":115,"end":119,"pageup":116,"pagedown":121,"f1":122,"f2":120,"f3":99,"f4":118,"f5":96,"f6":97,"f7":98,"f8":100,"f9":101,"f10":109,"f11":103,"f12":111]
/// Key codes of the numeric keypad, whose digits would otherwise stand in for a layout's shifted top-row digits.
let KEYPAD_KEY_CODES: Set<Int> = [65, 67, 69, 71, 75, 76, 78, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92]
/// Which key types each character in a keyboard layout, unmodified and with Command held. The two differ on layouts such as
/// Dvorak - QWERTY ⌘, and non-Latin layouts (Russian, Greek) reach Latin shortcuts only through the Command map.
struct LayoutKeyCodes {
    let plain: [String: CGKeyCode]
    let command: [String: CGKeyCode]
    /// A Command chord is matched the way the layout's Command map types it; anything else as typed unmodified.
    func code(for character: String, flags: CGEventFlags) -> CGKeyCode? {
        flags.contains(.maskCommand) ? command[character] ?? plain[character] : plain[character] ?? command[character]
    }
}
/// Reads a layout's character-to-key tables. Keypad keys are left out; the lowest key code wins a duplicate character.
func layoutKeyCodes(_ source: TISInputSource) -> LayoutKeyCodes? {
    guard let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { return nil }
    let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
    return data.withUnsafeBytes { buffer -> LayoutKeyCodes? in
        guard let layout = buffer.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
        func table(modifierState: UInt32) -> [String: CGKeyCode] {
            var table: [String: CGKeyCode] = [:]
            for code in 0..<128 where !KEYPAD_KEY_CODES.contains(code) {
                var deadKeyState: UInt32 = 0, length = 0
                var characters = [UniChar](repeating: 0, count: 4)
                let status = UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDown), modifierState, UInt32(LMGetKbdType()), OptionBits(1 << kUCKeyTranslateNoDeadKeysBit), &deadKeyState, characters.count, &length, &characters)
                guard status == noErr, length == 1, characters[0] > 0x20, characters[0] != 0x7F else { continue }
                let character = String(utf16CodeUnits: characters, count: length).lowercased()
                if table[character] == nil { table[character] = CGKeyCode(code) }
            }
            return table
        }
        return LayoutKeyCodes(plain: table(modifierState: 0), command: table(modifierState: UInt32((cmdKey >> 8) & 0xFF)))
    }
}
/// The current keyboard layout's tables, rebuilt only when the user switches layout.
@MainActor var cachedLayoutKeyCodes: (id: String, codes: LayoutKeyCodes?)?
@MainActor func currentLayoutKeyCodes() -> LayoutKeyCodes? {
    guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
          let rawID = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return nil }
    let id = Unmanaged<CFString>.fromOpaque(rawID).takeUnretainedValue() as String
    if let cached = cachedLayoutKeyCodes, cached.id == id { return cached.codes }
    let codes = layoutKeyCodes(source)
    cachedLayoutKeyCodes = (id, codes)
    return codes
}
/// Parses a chord such as "Cmd+Shift+Z". A single character is sent from the key that types it in `layout` (the current
/// layout by default), so Cmd+Z stays undo on AZERTY and QWERTZ; named keys keep their fixed codes.
@MainActor func parseKey(_ key: String, layout: LayoutKeyCodes? = nil) throws -> KeyChord {
    let parts = key.lowercased().split(separator: "+").map(String.init)
            guard let last = parts.last else { throw ComputerError("invalid_arguments", "Key is empty.") }
            var flags: CGEventFlags = []
            for modifier in parts.dropLast() { switch modifier { case "cmd", "command", "meta", "super": flags.insert(.maskCommand); case "shift": flags.insert(.maskShift); case "alt", "option", "opt": flags.insert(.maskAlternate); case "ctrl", "control": flags.insert(.maskControl); default: throw ComputerError("invalid_arguments", "Unknown key modifier.") } }
            let aliases = ["esc": "escape", "arrowleft": "left", "arrowright": "right", "arrowup": "up", "arrowdown": "down", "forwarddelete": "delete", "pgup": "pageup", "pgdn": "pagedown", "pgdown": "pagedown", "minus": "-", "equal": "=", "equals": "=", "comma": ",", "period": ".", "slash": "/", "semicolon": ";", "quote": "'", "backslash": "\\", "backtick": "`", "grave": "`", "leftbracket": "[", "rightbracket": "]"]
            let name = aliases[last] ?? last
            let layoutCode = name.count == 1 ? (layout ?? currentLayoutKeyCodes())?.code(for: name, flags: flags) : nil
            guard let code = layoutCode ?? ANSI_KEY_CODES[name] else { throw ComputerError("unsupported_key", "Unsupported key name. Use names such as Enter, Tab, Escape, Backspace, Delete (forward delete), Left, PageUp, F5, or a single character, with Cmd/Shift/Alt/Ctrl modifiers.") }
            // The Apple menu's Log Out (Shift-Command-Q, with Option without asking), Lock Screen (Control-Command-Q) and
            // Force Quit (Option-Command-Escape), and Control-F2, which moves keyboard focus to the menu bar. Q is matched by
            // the key the app reads as Command-Q, so a layout that types another letter there is covered too.
            let command = flags.contains(.maskCommand)
            if (command && !flags.isDisjoint(with: [.maskShift, .maskControl]) && code == (layout ?? currentLayoutKeyCodes())?.code(for: "q", flags: .maskCommand) ?? 12)
                || (name == "escape" && command && flags.contains(.maskAlternate)) || (name == "f2" && flags.contains(.maskControl)) {
                throw ComputerError("protected_control", "Computer use does not send system shortcuts (Log Out, Lock Screen, Force Quit, menu-bar focus); ask the user.")
            }
            return KeyChord(code: code, flags: flags, name: name)
}
/// The actions a batch may run; each is validated again by its own action path when it runs.
let BATCH_ACTIONS: Set<String> = ["click", "type_text", "set_value", "press_key", "scroll", "perform_action"]
@MainActor func validateBatchSteps(_ steps: [Parameters]) throws {
    guard (1...8).contains(steps.count) else { throw ComputerError("invalid_arguments", "A batch requires 1 to 8 steps.") }
    var units = 0
    for step in steps {
        guard let action = step.action, BATCH_ACTIONS.contains(action), step.bundleId == nil, step.snapshotId == nil else {
            throw ComputerError("invalid_arguments", "Batch steps are click, type_text, set_value, press_key, scroll or perform_action, without their own app or snapshot.")
        }
        // Malformed steps are refused before step 1 runs, so a typo never leaves a half-applied batch.
        if step.label != nil {
            guard ["click", "type_text", "set_value", "perform_action"].contains(action), step.elementId == nil, step.x == nil, step.y == nil, step.windowId == nil else {
                throw ComputerError("invalid_arguments", "Only click, type_text, set_value and perform_action steps take a label, in place of elementId, x and y.")
            }
        } else if step.role != nil { throw ComputerError("invalid_arguments", "A step's role narrows its label; give the label too.") }
        let element = step.elementId ?? step.label
        switch action {
        case "type_text": _ = try required(step.text, "text")
        case "set_value": _ = try required(element, "elementId"); _ = try required(step.value, "value")
        case "perform_action": _ = try required(element, "elementId"); _ = try required(step.accessibilityAction, "accessibilityAction")
        case "press_key": _ = try parseKey(required(step.key, "key"))
        case "click":
            guard ["left", "right"].contains(step.button ?? "left"), (1...3).contains(step.clickCount ?? 1) else { throw ComputerError("invalid_arguments", "Invalid button or clickCount.") }
            guard element != nil || (step.x != nil && step.y != nil) else { throw ComputerError("invalid_arguments", "A click step needs an elementId, a label, or x and y.") }
        case "scroll":
            guard step.elementId != nil || (step.x != nil && step.y != nil) else { throw ComputerError("invalid_arguments", "A scroll step needs an elementId or x and y.") }
            guard step.deltaX != nil || step.deltaY != nil else { throw ComputerError("invalid_arguments", "A scroll step needs deltaX or deltaY.") }
        default: break
        }
        units += (step.text?.utf16.count ?? 0) + (step.value?.utf16.count ?? 0)
    }
    guard units <= 32000 else { throw ComputerError("invalid_arguments", "Combined batch text exceeds 32000 UTF-16 units.") }
}
@MainActor func validateInputSteps(_ steps: [Parameters]) throws {
    guard (1...32).contains(steps.count) else { throw ComputerError("invalid_arguments", "Input sequence requires 1 to 32 steps.") }
    var units = 0
    for step in steps {
        if step.action == "type_text" { units += try required(step.text, "text").utf16.count }
        else if step.action == "press_key" { _ = try parseKey(required(step.key, "key")) }
        else { throw ComputerError("invalid_arguments", "Sequence supports only type_text and press_key.") }
    }
    guard units <= 32000 else { throw ComputerError("invalid_arguments", "Combined text exceeds 32000 UTF-16 units.") }
}
/// Tab, Escape and Command shortcuts other than select-all, undo and the clipboard can move focus out of the editor.
@MainActor func keyMayChangeFocus(_ key: String, layout: LayoutKeyCodes? = nil) throws -> Bool {
    let chord = try parseKey(key, layout: layout)
    return chord.name == "tab" || chord.name == "escape" || (chord.flags.contains(.maskCommand) && !["a", "z", "c", "v", "x"].contains(chord.name))
}
func sendEditorKey(element: AXUIElement, pid: pid_t, chord: KeyChord) throws {
    if chord.isSelectAll {
        var settable: DarwinBoolean = false
        if AXUIElementIsAttributeSettable(element, kAXSelectedTextRangeAttribute as CFString, &settable) == .success, settable.boolValue, let value = attribute(element, kAXValueAttribute) as? String {
            var range = CFRange(location: 0, length: value.utf16.count)
            if let selected = AXValueCreate(.cfRange, &range) { try dispatchAX(element) { AXUIElementSetAttributeValue($0, kAXSelectedTextRangeAttribute as CFString, selected) }; return }
        }
    }
    try postChord(pid: pid, chord: chord)
}
/// Sends a chord unless it would run a command computer use never runs: any key but Escape while the Apple menu is
/// open, where arrows and type-to-select reach Log Out, and in Finder or the Dock a Command-Delete with Shift or
/// Option, which empties the Trash or deletes without it. Moving items to the Trash stays available.
func postChord(pid: pid_t, chord: KeyChord) throws {
    if !(chord.name == "escape" && chord.flags.isEmpty) { try requireAppleMenuClosed(pid: pid) }
    if ["backspace", "delete"].contains(chord.name), chord.flags.contains(.maskCommand), !chord.flags.isDisjoint(with: [.maskShift, .maskAlternate]), ownsTrash(pid) {
        throw permanentDeleteRefused()
    }
    if ["return", "enter", "space"].contains(chord.name), ownsTrash(pid) { try requireKeyRunsNoPermanentDelete(pid: pid) }
    try postKey(pid: pid, code: chord.code, flags: chord.flags)
}
/// In Finder and the Dock, Return, Enter and Space press what the keyboard has chosen: an open menu's highlighted
/// item, or the focused window's default or focused button. Refused while any menu is open, since keys there can
/// reach Empty Trash, and when the button is a permanent delete, such as the alert for an item that cannot go to the
/// Trash. Menu commands stay available by label or elementId.
func requireKeyRunsNoPermanentDelete(pid: pid_t) throws {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.25)
    // A context menu is the app's own child; a menu-bar menu shows as its selected bar item.
    let contextMenuOpen = (attribute(root, kAXChildrenAttribute) as? [AXUIElement] ?? []).contains { attribute($0, kAXRoleAttribute) as? String == kAXMenuRole }
    let barItems = attribute(root, kAXMenuBarAttribute).flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? attribute(unsafeBitCast($0, to: AXUIElement.self), kAXChildrenAttribute) as? [AXUIElement] : nil } ?? []
    if contextMenuOpen || barItems.contains(where: { attribute($0, kAXSelectedAttribute) as? Bool == true }) {
        throw ComputerError("protected_control", "A menu is open in this app; close it with Escape, and run menu commands by label or elementId instead of the keyboard.")
    }
    for name in [kAXFocusedWindowAttribute, kAXFocusedUIElementAttribute] {
        guard let raw = attribute(root, name), CFGetTypeID(raw) == AXUIElementGetTypeID() else { continue }
        var target = unsafeBitCast(raw, to: AXUIElement.self)
        if name == kAXFocusedWindowAttribute {
            guard let rawButton = attribute(target, kAXDefaultButtonAttribute), CFGetTypeID(rawButton) == AXUIElementGetTypeID() else { continue }
            target = unsafeBitCast(rawButton, to: AXUIElement.self)
        }
        try requirePermittedControl(target, pid: pid)
    }
}
/// Refuses keyboard input while the app's Apple menu is open, since keys then drive the menu.
func requireAppleMenuClosed(pid: pid_t) throws {
    if let apple = appleMenuBarItem(pid: pid), attribute(apple, kAXSelectedAttribute) as? Bool == true {
        throw ComputerError("protected_control", "The Apple menu is open, and computer use does not operate it; press Escape to close it.")
    }
}
func postKey(pid: pid_t, code: CGKeyCode, flags: CGEventFlags = [], text: String? = nil) throws {
    guard let source = CGEventSource(stateID: .privateState), let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true), let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else { throw ComputerError("input_failed", "Could not create keyboard event.") }
    down.flags = flags; up.flags = flags
    if let text { let chars = Array(text.utf16); chars.withUnsafeBufferPointer { down.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: $0.baseAddress) } }
    inputDispatched = true
    down.postToPid(pid); up.postToPid(pid)
}
func mapPoint(frame: CGRect, x: Double, y: Double) throws -> CGPoint {
    guard x.isFinite, y.isFinite, x >= 0, y >= 0, x < frame.width, y < frame.height else { throw ComputerError("invalid_coordinates", "Coordinates must lie within the selected window in points.") }
    return CGPoint(x: frame.minX + x, y: frame.minY + y)
}
/// `target` is the observed element an element-targeted click aims at: a point in no window, which the checks would
/// refuse, is still accepted when it lands on that element, such as a Finder desktop icon.
func requireForegroundTarget(pid: pid_t, windowID: String, window: AXUIElement, point: CGPoint, frame: CGRect, target: AXUIElement? = nil) throws {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { throw ComputerError("foreground_required", "Coordinate mouse input requires the target app in front. Retry this action with the same snapshot and activateFirst: true, or call activate_app and observe again.") }
    guard try windowRect(windowID, pid: pid) == frame else { throw ComputerError("stale_window", "Window moved during input; observe it again.") }
    guard let hit = elementAtPoint(point) else { throw ComputerError("window_occluded", "Cannot confirm which window receives this point; observe again before retrying.") }
    var owner: pid_t = 0
    guard AXUIElementGetPid(hit, &owner) == .success, owner == pid else {
        // Naming the app on top tells the agent whether to bring its target forward or dismiss something.
        let app = owner > 0 ? NSRunningApplication(processIdentifier: owner) : nil
        let cover = app.map { " (" + [bounded($0.localizedName ?? "unknown app", 80), $0.bundleIdentifier.map { bounded($0, 120) }].compactMap { $0 }.joined(separator: ", ") + ")" } ?? ""
        if let bundle = app?.bundleIdentifier, SYSTEM_PROMPT_APPS.contains(bundle.lowercased()) {
            throw ComputerError("window_occluded", "The target point is covered by a macOS prompt\(cover) that computer use does not operate, and it stays in front. Leave it for the user and keep going without that point: act on the target's elementId with set_value, perform_action or keys, reach it from another part of the window or another app, and mention the waiting prompt when you finish.")
        }
        throw ComputerError("window_occluded", "The target point is covered by another app's window\(cover). To bring this app forward, retry this action with the same snapshot and activateFirst: true; otherwise dismiss what covers it and observe again.")
    }
    // The point must belong to the observed window (its sheets and popovers report it as their window),
    // to one of the app's dialogs or floating panels above it, or to an open menu, which has no window.
    // Anything unconfirmed is refused.
    if let hitWindow = containingWindow(hit) {
        guard acceptsInput(hitWindow, observed: [(window, frame)]) else {
            throw ComputerError("window_occluded", "Another of this app's windows covers the target point; observe that window and target it instead.")
        }
    } else if ![kAXMenuRole, kAXMenuItemRole, kAXMenuBarRole, kAXMenuBarItemRole].contains(attribute(hit, kAXRoleAttribute) as? String ?? ""), !hitLandsOnTarget(hit, target, pid: pid) {
        // Out-of-process panels (open and save) expose their contents without a window; they are
        // reachable only inside the app's focused sheet, which must belong to the observed window.
        let root = AXUIElementCreateApplication(pid)
        guard let rawSheet = attribute(root, kAXFocusedWindowAttribute), CFGetTypeID(rawSheet) == AXUIElementGetTypeID(),
              case let sheet = unsafeBitCast(rawSheet, to: AXUIElement.self), attribute(sheet, kAXRoleAttribute) as? String == kAXSheetRole,
              elementRect(sheet)?.contains(point) == true, acceptsInput(sheet, observed: [(window, frame)]) else {
            throw ComputerError("window_occluded", "Cannot confirm which window receives this point; observe again before retrying.")
        }
    }
}
/// Whether a hit lands on the targeted element or inside it, and passes the checks the target itself passed:
/// a container's center can hold another control.
func hitLandsOnTarget(_ hit: AXUIElement, _ target: AXUIElement?, pid: pid_t) -> Bool {
    guard let target else { return false }
    AXUIElementSetMessagingTimeout(hit, 0.25)
    return isSelfOrDescendant(hit, of: target) && (try? requireNonSecure(hit)) != nil && (try? requirePermittedControl(hit, pid: pid)) != nil
}
/// Finder's rename editor takes keyboard focus outside any window: it hangs off the application element, and the app
/// reports no focused window while it is open. Such a text editor counts as in an observed window when it lies inside one.
func windowlessEditorInside(_ element: AXUIElement, pid: pid_t, observed: [(element: AXUIElement, frame: CGRect)]) -> Bool {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.25)
    guard attribute(root, kAXFocusedWindowAttribute) == nil, containingWindow(element) == nil, takesText(element),
          let rect = elementRect(element), rect.width > 0, rect.height > 0 else { return false }
    return observed.contains { $0.frame.contains(rect) && elementRect($0.element) == $0.frame }
}
/// The window a sheet is attached to: its parent, or for an out-of-process panel that reports no
/// parent, the window it reports as its own.
func sheetOwner(_ sheet: AXUIElement) -> AXUIElement? {
    for name in [kAXParentAttribute, kAXWindowAttribute] {
        if let raw = attribute(sheet, name), CFGetTypeID(raw) == AXUIElementGetTypeID() {
            let owner = unsafeBitCast(raw, to: AXUIElement.self)
            if attribute(owner, kAXRoleAttribute) as? String == kAXWindowRole { return owner }
        }
    }
    return nil
}
/// Whether input aimed at an observed window may go to `window`: the observed window itself, or one of
/// the app's dialogs or floating panels above it. Another document window, or one whose kind cannot be
/// read, is refused.
func acceptsInput(_ window: AXUIElement, observed: [(element: AXUIElement, frame: CGRect)]) -> Bool {
    if observed.contains(where: { CFEqual($0.element, window) && elementRect(window) == $0.frame }) { return true }
    // A sheet (Go to Folder, an open or save panel) belongs to the window it is attached to.
    if attribute(window, kAXRoleAttribute) as? String == kAXSheetRole { return sheetOwner(window).map { acceptsInput($0, observed: observed) } ?? false }
    let auxiliary: Set<String> = [kAXDialogSubrole, kAXSystemDialogSubrole, kAXFloatingWindowSubrole, kAXSystemFloatingWindowSubrole]
    return (attribute(window, kAXSubroleAttribute) as? String).map(auxiliary.contains) ?? false
}
/// The element that receives a click at a global point. Notification Center and the Dock keep
/// full-screen click-through windows above every app, so the topmost window in the window list is not
/// the click target; Accessibility hit-testing follows the window server's routing. Without an answer
/// the target is unknown, and the caller refuses the input.
func elementAtPoint(_ point: CGPoint) -> AXUIElement? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 0.25)
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success else { return nil }
    return hit
}
final class CoordinateDispatch {
    private(set) var hasDispatched = false
    func willDispatch() { hasDispatched = true; inputDispatched = true }
    func classify(_ error: ComputerError) -> ComputerError {
        ComputerError(error.code, error.message, dispatchState: hasDispatched ? nil : "not_started")
    }
}
@MainActor
func coordinateAction(_ operation: (CoordinateDispatch) async throws -> Void) async throws {
    let dispatch = CoordinateDispatch()
    do { try await operation(dispatch) }
    catch let error as ComputerError { throw dispatch.classify(error) }
}
func postMouse(pid: pid_t, type: CGEventType, point: CGPoint, button: CGMouseButton, count: Int = 1, windowID: String? = nil, window: AXUIElement? = nil, frame: CGRect? = nil, target: AXUIElement? = nil, release: Bool = false, dispatch: CoordinateDispatch) throws {
    guard let windowID, let frame else { throw ComputerError("invalid_window", "Mouse input requires an observed app window.") }
    if !release {
        guard let window else { throw ComputerError("invalid_window", "Mouse input requires an observed app window.") }
        try requireForegroundTarget(pid: pid, windowID: windowID, window: window, point: point, frame: frame, target: target)
    }
    guard let source = CGEventSource(stateID: .privateState), let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { throw ComputerError("input_failed", "Could not create mouse event.") }
    event.setIntegerValueField(.mouseEventClickState, value: Int64(count))
    dispatch.willDispatch()
    event.post(tap: .cghidEventTap)
}

/// Clicks the center of an observed text control so it takes keyboard focus, only when that point lands on
/// the control (or a text control inside it) within its observed window; otherwise nothing is sent and the focus check decides.
@MainActor
func focusByClicking(_ element: AXUIElement, pid: pid_t, snapshot: Snapshot, caretIrrelevant: Bool) async throws {
    guard let rect = elementRect(element), let windowID = snapshot.windowId(holding: element),
          let frame = snapshot.windowFrames[windowID], let window = snapshot.windowElements[windowID] else { return }
    let center = CGPoint(x: rect.midX, y: rect.midY)
    // The point must land on the editor or a text control inside it, never a button or row nested in a container.
    guard takesText(element), frame.contains(center), let hit = elementAtPoint(center) else { return }
    let insideEditor = try takesText(hit) && ancestorPath(hit, to: element) != nil
    // Secure inputs stay untargetable, so a password field is never clicked into focus either.
    guard CFEqual(hit, element) || insideEditor, (try? requireNonSecure(hit)) != nil else { return }
    do {
        try await coordinateAction { dispatch in
            try checkCancellation()
            try postMouse(pid: pid, type: .leftMouseDown, point: center, button: .left, windowID: windowID, window: window, frame: frame, dispatch: dispatch)
            try postMouse(pid: pid, type: .leftMouseUp, point: center, button: .left, windowID: windowID, window: window, frame: frame, release: true, dispatch: dispatch)
        }
    } catch let error as ComputerError where error.dispatchState == "not_started" {
        // A mouse guard refused the point before anything was sent; the focus check reports the outcome.
        return
    }
    // A click leaves the caret where it landed; typing inserts at the end, as after an Accessibility focus.
    let root = AXUIElementCreateApplication(pid)
    for _ in 0..<5 {
        try await Task.sleep(for: .milliseconds(50))
        guard let focused = attribute(root, kAXFocusedUIElementAttribute), holdsFocus(focused, element) else { continue }
        if caretIrrelevant || caretAtEnd(unsafeBitCast(focused, to: AXUIElement.self)) { return }
        throw ComputerError("caret_unconfirmed", "The editor was clicked into focus, but its caret could not be confirmed at the end, so no text was sent. Observe the app, then use set_value, or start an input_sequence with Cmd+A.")
    }
    throw ComputerError("caret_unconfirmed", "The editor was clicked, but it did not take keyboard focus in time, so no text was sent. Observe the app before retrying.")
}
/// Whether the caret is at the end of `editor`'s text, moving it there when the editor allows: an empty
/// editor qualifies, and a move counts only once the selection range reads back at the end.
func caretAtEnd(_ editor: AXUIElement) -> Bool {
    guard let length = (attribute(editor, kAXValueAttribute) as? String)?.utf16.count
        ?? (attribute(editor, kAXNumberOfCharactersAttribute) as? NSNumber)?.intValue else { return false }
    if length == 0 { return true }
    func selection() -> CFRange? {
        guard let raw = attribute(editor, kAXSelectedTextRangeAttribute), CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
        var range = CFRange(); return AXValueGetValue(unsafeBitCast(raw, to: AXValue.self), .cfRange, &range) ? range : nil
    }
    if let range = selection(), range.location == length, range.length == 0 { return true }
    var settable: DarwinBoolean = false
    var end = CFRange(location: length, length: 0)
    guard AXUIElementIsAttributeSettable(editor, kAXSelectedTextRangeAttribute as CFString, &settable) == .success, settable.boolValue,
          let value = AXValueCreate(.cfRange, &end),
          AXUIElementSetAttributeValue(editor, kAXSelectedTextRangeAttribute as CFString, value) == .success,
          let moved = selection() else { return false }
    return moved.location == length && moved.length == 0
}
func discoverApps() throws -> [[String: Any]] {
    var entries: [String: [String: Any]] = [:]
    let roots = [URL(fileURLWithPath: "/Applications"), URL(fileURLWithPath: "/System/Applications"), FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
    var inspected = 0
    scanRoots: for root in roots {
        guard let enumerator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles]) else { continue }
        for case let url as URL in enumerator {
            try checkCancellation()
            if inspected >= 5000 || entries.count >= 1000 { break scanRoots }
            inspected += 1
            if url.pathExtension == "app" {
                enumerator.skipDescendants()
                guard let bundle = Bundle(url: url), let id = bundle.bundleIdentifier, id.utf8.count <= 255 else { continue }
                let name = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? bundle.object(forInfoDictionaryKey: "CFBundleName") as? String ?? url.deletingPathExtension().lastPathComponent
                entries[id] = ["bundleId": id, "name": bounded(name, 1024), "isActive": false]
            } else if enumerator.level >= 3 { enumerator.skipDescendants() }
        }
    }
    for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
        guard let id = app.bundleIdentifier, id.utf8.count <= 255 else { continue }
        entries[id] = ["bundleId": id, "name": bounded((app.localizedName ?? id), 1024), "pid": app.processIdentifier, "isActive": app.isActive]
    }
    return Array(entries.values.sorted { ($0["bundleId"] as? String ?? "") < ($1["bundleId"] as? String ?? "") }.prefix(1000))
}
@MainActor
final class Driver {
    let cursor = AgentCursor()
    var snapshots: [String: Snapshot] = [:]
    /// Each app's latest observation, kept after actions consume `snapshots` so the next read reuses its element ids.
    var lastObserved: [String: Snapshot] = [:]
    /// Each app's next element id, kept apart from the evictable history so ids never repeat while that process runs.
    var nextOrdinals: [String: (pid: pid_t, launchDate: Date?, next: Int)] = [:]
    func point(_ p: Parameters, app: NSRunningApplication, snapshot: Snapshot, end: Bool = false) throws -> CGPoint {
        if let elementId = p.elementId, !end {
            guard let frame = elementRect(try snapshot.element(elementId)) else { throw ComputerError("element_unavailable", "Element has no usable frame.") }
            return CGPoint(x: frame.midX, y: frame.midY)
        }
        let windowId = try required(p.windowId ?? snapshot.selectedWindowId, "windowId")
        let frame = try windowRect(windowId, pid: app.processIdentifier)
        guard snapshot.windowFrames[windowId] == frame else { throw ComputerError("stale_window", "Window moved or changed; observe it again.") }
        let x = try required(end ? p.toX : p.x, end ? "toX" : "x"); let y = try required(end ? p.toY : p.y, end ? "toY" : "y")
        let position = try mapPoint(frame: frame, x: x, y: y)
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 0.25)
        var target: AXUIElement?
        if AXUIElementCopyElementAtPosition(root, Float(position.x), Float(position.y), &target) == .success, let target {
            try requireNonSecure(target)
            try requirePermittedControl(target, pid: app.processIdentifier)
        }
        return position
    }
    /// Pointer clicks at an element's center or at window-local coordinates, each press checked for where it lands.
    func pointerClick(_ p: Parameters, app: NSRunningApplication, snapshot: Snapshot, button: String, count: Int) async throws {
        let pid = app.processIdentifier
        try await coordinateAction { dispatch in
            let position = try point(p, app: app, snapshot: snapshot); let mouse: CGMouseButton = button == "right" ? .right : .left
            // Coordinates are window-local to the requested (or selected) window. An element targets its own window;
            // one in no window (a desktop icon, an out-of-process panel's content) is checked against the selected one.
            let target = try p.elementId.map { try snapshot.element($0) }
            let windowID = try required(p.windowId ?? target.flatMap { snapshot.windowId(holding: $0) } ?? snapshot.selectedWindowId, "windowId")
            let frame = try required(snapshot.windowFrames[windowID], "window frame")
            for click in 1...count {
                try checkCancellation()
                try postMouse(pid: pid, type: button == "right" ? .rightMouseDown : .leftMouseDown, point: position, button: mouse, count: click, windowID: windowID, window: snapshot.windowElements[windowID], frame: frame, target: target, dispatch: dispatch)
                try postMouse(pid: pid, type: button == "right" ? .rightMouseUp : .leftMouseUp, point: position, button: mouse, count: click, windowID: windowID, window: snapshot.windowElements[windowID], frame: frame, release: true, dispatch: dispatch)
            }
        }
    }
    func activate(_ app: NSRunningApplication) async throws {
        guard app.activate(options: []) else { throw ComputerError("activation_failed", "macOS did not accept app activation.") }
        // An app reports itself active a moment before it owns the menu bar; until then its menu commands do not run.
        // Only a regular app ever owns it.
        let ownsMenus = app.activationPolicy == .regular
        for _ in 0..<20 {
            try checkCancellation()
            if app.isActive && (!ownsMenus || NSWorkspace.shared.menuBarOwningApplication?.processIdentifier == app.processIdentifier) { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        guard app.isActive else { throw ComputerError("activation_failed", "App did not become active; observe before retrying.") }
    }
    func execute(_ request: Request) async throws -> [String: Any] {
        try checkCancellation()
        let p = request.params
        switch request.method {
        case "diagnose_screen_capture":
            guard #available(macOS 14.0, *) else { throw ComputerError("unsupported_os", "ScreenCaptureKit requires macOS 14.") }
            let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
            _ = content
            return ["kind": "status", "platform": "darwin", "accessibility": AXIsProcessTrusted(), "screenRecording": true]
        case "request_permission":
            switch p.permission {
            case "accessibility":
                let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                _ = AXIsProcessTrustedWithOptions(options)
            case "screenCapture": _ = CGRequestScreenCaptureAccess()
            case "reminders": _ = try? await EKEventStore().requestFullAccessToReminders()
            case "calendars": _ = try? await EKEventStore().requestFullAccessToEvents()
            case "contacts": _ = try? await CNContactStore().requestAccess(for: .contacts)
            default: throw ComputerError("invalid_arguments", "Unknown permission.")
            }
            return ["kind": "status", "platform": "darwin", "accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess(), "reminders": eventKitAuthorization(.reminder), "calendars": eventKitAuthorization(.event), "contacts": contactsAuthorization()]
        case "status": return ["kind": "status", "platform": "darwin", "accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess(), "reminders": eventKitAuthorization(.reminder), "calendars": eventKitAuthorization(.event), "contacts": contactsAuthorization()]
        case "list_apps": return ["kind": "apps", "apps": try discoverApps()]
        case "app_command":
            inputDispatched = false
            let command = try required(p.command, "command")
            // EventKit only fetches reminders asynchronously.
            if command.name == "find_reminders" { return try await findReminders(command) }
            return try runAppCommand(command, expected: p.expected)
        case "activate_app":
            try requireAccessibility()
            let app = try await appFor(p.bundleId, launch: true)
            try await activate(app)
            snapshots.removeValue(forKey: app.bundleIdentifier!)
            return ["kind": "action", "action": "activate_app", "bundleId": app.bundleIdentifier!, "dispatched": true, "verified": true]
        case "get_app_state":
            try requireAccessibility()
            let app = try await appFor(p.bundleId, launch: true); let bundle = app.bundleIdentifier!
            let ordinal = nextOrdinals[bundle].flatMap { $0.pid == app.processIdentifier && $0.launchDate == app.launchDate ? $0.next : nil } ?? 0
            let snapshot = Snapshot(app: app, previous: lastObserved[bundle], nextOrdinal: ordinal)
            let preferredFrame = try p.windowId.map { try windowRect($0, pid: app.processIdentifier) }
            try await snapshot.read(preferredWindowFrame: preferredFrame)
            let axWindows = snapshot.nodes.compactMap { node in node["role"] as? String == kAXWindowRole ? (node["elementId"] as? String).flatMap { snapshot.elements[$0] } : nil }
            let axWindowFrames = axWindows.compactMap(elementRect)
            let entries = windowsFor(app.processIdentifier).prefix(100)
            func onScreen(_ entry: [String: Any]) -> Bool { entry[kCGWindowIsOnscreen as String] as? Bool == true }
            // A background tab is an off-screen window with the bounds of the tab in front, which is the
            // only one Accessibility shows, so it can be neither observed nor targeted.
            let onScreenRects = entries.filter(onScreen).compactMap(windowBounds)
            let windows = entries.compactMap { entry -> [String: Any]? in
                guard let id = entry[kCGWindowNumber as String] as? NSNumber, let rect = windowBounds(entry), rect.width > 0, rect.height > 0, axWindowFrames.contains(rect), onScreen(entry) || !onScreenRects.contains(rect) else { return nil }
                snapshot.windowFrames[id.stringValue] = rect
                // Public APIs match a window-list entry to its Accessibility window only by bounds; when
                // two windows share bounds that match is ambiguous, so neither gets an identity and
                // input aimed at either is refused. An off-screen (minimized) window takes no input either.
                let matches = axWindows.filter { elementRect($0) == rect }
                if matches.count == 1, onScreen(entry) { snapshot.windowElements[id.stringValue] = matches[0] }
                var result: [String: Any] = ["windowId": id.stringValue, "title": entry[kCGWindowName as String] as? String ?? ""]
                if let title = result["title"] as? String { result["title"] = bounded(title, 4096) }
                result.merge(rectJSON(rect)) { _, new in new }; return result
            }
            if snapshots.count >= 16 { snapshots.removeAll() }
            if lastObserved[bundle] == nil, lastObserved.count >= 16, let evicted = lastObserved.keys.first { lastObserved.removeValue(forKey: evicted) }
            snapshots[bundle] = snapshot
            lastObserved[bundle] = snapshot
            nextOrdinals[bundle] = (app.processIdentifier, app.launchDate, snapshot.nextOrdinal)
            let root = AXUIElementCreateApplication(app.processIdentifier)
            let focusedID = attribute(root, kAXFocusedWindowAttribute).flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? snapshot.windowId(holding: unsafeBitCast($0, to: AXUIElement.self)) : nil }
            // Parents precede children in traversal order, so one pass carries each window's id down its subtree.
            var nodeWindows: [String: String] = [:]
            for index in snapshot.nodes.indices {
                guard let id = snapshot.nodes[index]["elementId"] as? String else { continue }
                var windowID: String?
                if snapshot.nodes[index]["role"] as? String == kAXWindowRole, let element = snapshot.elements[id] { windowID = snapshot.windowId(holding: element) }
                else if let parentID = snapshot.nodes[index]["parentId"] as? String { windowID = nodeWindows[parentID] }
                if let windowID { snapshot.nodes[index]["windowId"] = windowID; nodeWindows[id] = windowID }
            }
            guard let selectedWindowId = p.windowId ?? focusedID ?? windows.first?["windowId"] as? String else { throw ComputerError("app_window_unavailable", "No accessible app window is available. Open a window, then observe the app again.") }
            guard snapshot.windowFrames[selectedWindowId] != nil else { throw ComputerError("window_unavailable", "Selected window does not belong to the app.") }
            snapshot.selectedWindowId = selectedWindowId
            var result: [String: Any] = ["kind": "state", "windowId": selectedWindowId, "snapshotId": snapshot.id, "bundleId": app.bundleIdentifier!, "nodes": snapshot.nodes, "windows": windows, "truncated": snapshot.truncated]
            if p.includeScreenshot == true {
                do {
                    guard #available(macOS 14.0, *) else { throw ComputerError("unsupported_os", "Screenshots require macOS 14 or later.") }
                    result["screenshot"] = try await screenshot(pid: app.processIdentifier, windowID: selectedWindowId, observedFrame: try required(snapshot.windowFrames[selectedWindowId], "observed window frame"))
                } catch let error as ComputerError { result["screenshotError"] = bounded((error.code + ": " + error.message), 2000) }
                catch { result["screenshotError"] = bounded(("capture_failed: " + String(describing: error)), 2000) }
            }
            result["isActive"] = app.isActive
            return result
        case "click", "type_text", "input_sequence", "press_key", "scroll", "drag", "set_value", "perform_action", "batch": break
        default: throw ComputerError("unknown_method", "Unknown computer-use method.")
        }
        try requireAccessibility()
        let app = try await appFor(p.bundleId); let bundle = try required(app.bundleIdentifier, "bundleId")
        guard let snapshot = snapshots[bundle], snapshot.id == p.snapshotId, snapshot.pid == app.processIdentifier, snapshot.launchDate == app.launchDate, Date().timeIntervalSince(snapshot.created) < 60 else { throw ComputerError("stale_snapshot", "Observe the app again before acting.") }
        inputDispatched = false
        do {
            let result = try await act(request, app: app, bundle: bundle, snapshot: snapshot)
            snapshots.removeValue(forKey: bundle)
            return result
        } catch let error as ComputerError {
            // Input that reached the app may have changed it, so only an untouched app keeps its references.
            if inputDispatched { snapshots.removeValue(forKey: bundle); throw error }
            // Nothing landed, so the cursor must not suggest it did.
            cursor.hide()
            // Only a malformed or unsupported request leaves the observation itself usable.
            let requestError = ["invalid_arguments", "invalid_coordinates", "invalid_window", "unsupported_action", "unsupported_key", "element_unavailable", "secure_element", "protected_control", "foreground_required", "window_occluded"].contains(error.code)
            throw ComputerError(error.code, error.message + (requestError ? " Nothing was sent to the app; this snapshot is still valid." : ""), dispatchState: "not_started")
        } catch {
            snapshots.removeValue(forKey: bundle); throw error
        }
    }
    /// Shows where an action is about to land. Anything unclear shows nothing: the action's own checks decide its outcome.
    func showCursor(for method: String, _ p: Parameters, pid: pid_t, snapshot: Snapshot) {
        switch method {
        case "type_text", "input_sequence", "press_key": cursor.hide()
        case "click", "set_value", "perform_action", "scroll", "drag":
            var target: CGPoint?
            if let elementId = p.elementId {
                // An element with no size, such as an item of a closed menu, has nowhere to point at.
                if let element = snapshot.elements[elementId] {
                    AXUIElementSetMessagingTimeout(element, 0.25)
                    let values = attributes(element, [kAXPositionAttribute, kAXSizeAttribute])
                    target = axRect(position: values[kAXPositionAttribute], size: values[kAXSizeAttribute]).flatMap { $0.isEmpty ? nil : CGPoint(x: $0.midX, y: $0.midY) }
                }
            } else if let x = p.x, let y = p.y, let frame = (p.windowId ?? snapshot.selectedWindowId).flatMap({ snapshot.windowFrames[$0] }) {
                target = try? mapPoint(frame: frame, x: x, y: y)
            }
            if let target { cursor.show(at: target, in: pid, press: method != "scroll") } else { cursor.hide() }
        default: break
        }
    }
    func act(_ request: Request, app: NSRunningApplication, bundle: String, snapshot: Snapshot) async throws -> [String: Any] {
        let p = request.params
        let pid = app.processIdentifier
        // Set when an action reads back its own effect, as choosing a pop-up option does.
        var verified = false
        // input_sequence activates after its editor checks; pointer actions and batches do it before anything else.
        // A malformed batch is refused before step 1 runs or the app is brought forward.
        if request.method == "batch" { try validateBatchSteps(try required(p.steps, "steps")) }
        if p.activateFirst == true, ["click", "scroll", "drag", "batch"].contains(request.method) { try await activate(app) }
        showCursor(for: request.method, p, pid: pid, snapshot: snapshot)
        switch request.method {
        case "batch":
            let steps = try required(p.steps, "steps")
            var completed = 0
            // The desktop app gives the whole request 30 s; stopping here leaves room for one more step and
            // reports how far the batch got, where a timeout would lose that.
            let deadline = Date().addingTimeInterval(18)
            func stopped(_ message: String) -> [String: Any] {
                ["kind": "action", "action": "batch", "bundleId": bundle, "dispatched": true, "verified": false,
                 "sequence": ["completedSteps": completed, "totalSteps": steps.count, "error": bounded((message + " The remaining steps were not run; observe the app before continuing, and do not retry the batch."), 2000)]]
            }
            // Steps planned from the snapshot hold only while its windows, sheets, menus and popovers do. Once
            // they change, a step must name what it expects to find by label, and a key press follows only
            // after a label step has found its element in what is now on screen.
            var screenChanged = false
            var labelFound = false
            // The latest observation a label step took: steps let through after a screen change act on it.
            var current = snapshot
            for (index, step) in steps.enumerated() {
                // Stop can arrive during the previous step's render wait; no later step may start after it.
                do { try checkCancellation() } catch {
                    // Before any step ran nothing was sent, so Stop fails the batch as cancelled.
                    if completed == 0 { throw error }
                    return stopped("Stopped before step \(index + 1).")
                }
                if index > 0 && Date() >= deadline { return stopped("The batch ran out of time before step \(index + 1).") }
                let followsLabel = labelFound && step.elementId == nil && step.windowId == nil && (step.action == "press_key" || (step.action == "type_text" && step.x == nil))
                if screenChanged && step.label == nil && !followsLabel {
                    return stopped("A step before step \(index + 1) opened or closed a window, sheet, menu or popover, so steps that use this snapshot's references no longer apply.")
                }
                let before = uiStructure(pid: pid)
                do {
                    var params = step
                    var target = screenChanged ? current : snapshot
                    var openedMenu: AXUIElement?
                    if let label = step.label {
                        // The batch's own snapshot stays current, so a first step that finds nothing leaves it usable.
                        defer { snapshots[bundle] = snapshot }
                        // An earlier step may have quit the app; observing would launch it again.
                        guard !app.isTerminated else { throw ComputerError("app_unavailable", "The app quit during the batch.") }
                        // A fresh observation, as get_app_state takes it, so the element's id and window are current.
                        // UI an earlier step opened can take a moment longer to appear than the settle wait, and an
                        // app that just came forward can take as long to answer for its menus.
                        for attempt in 0... {
                            _ = try await execute(Request(id: request.id, method: "get_app_state", params: Parameters(bundleId: bundle)))
                            target = try required(snapshots[bundle], "observation")
                            switch try target.element(labelled: label, role: step.role, before: deadline) {
                            case .success(let id): params.elementId = id
                            case .failure(let error):
                                guard (index > 0 || step.role == kAXMenuItemRole) && attempt < 3 && Date() < deadline else { throw error }
                                try await Task.sleep(for: .milliseconds(250))
                                continue
                            }
                            break
                        }
                        current = target
                        // An item of a closed menu can ignore a press for a moment after the app comes forward;
                        // opening its menu first, as a user would, makes the press run the command.
                        if step.role == kAXMenuItemRole, let item = try? target.element(params.elementId), (elementRect(item)?.height ?? 0) == 0,
                           let bar = ancestor(of: item, role: kAXMenuBarItemRole) {
                            try performAXAction(bar, kAXPressAction, press: true)
                            // An item that opens a submenu leaves its menu open by design.
                            let submenu = (attribute(item, kAXChildrenAttribute) as? [AXUIElement] ?? []).contains { attribute($0, kAXRoleAttribute) as? String == kAXMenuRole }
                            if !submenu { openedMenu = bar }
                            await settle(pid: pid)
                        }
                        // A menu item found past the observation took a new id; later observations must not reuse it.
                        nextOrdinals[bundle] = (app.processIdentifier, app.launchDate, target.nextOrdinal)
                    }
                    do {
                        _ = try await act(Request(id: request.id, method: try required(step.action, "action"), params: params), app: app, bundle: bundle, snapshot: target)
                    } catch {
                        if let bar = openedMenu { await closeMenu(of: bar, pid: pid) }
                        throw error
                    }
                    // A disabled item leaves the menu this step opened on screen. Whether the item ran is left to the
                    // fresh state: a menu that closes late does not prove the command failed.
                    if let bar = openedMenu { await closeMenu(of: bar, pid: pid) }
                    if step.label != nil { labelFound = true }
                }
                catch {
                    // A first step that sent nothing fails like the single action, keeping the snapshot valid.
                    if completed == 0 && !inputDispatched {
                        guard let error = error as? ComputerError else { throw error }
                        throw ComputerError(error.code, "Batch step 1 failed: " + error.message, dispatchState: error.dispatchState)
                    }
                    cursor.hide()
                    return stopped("Step \(index + 1) failed: " + ((error as? ComputerError)?.message ?? "its outcome is unknown."))
                }
                completed += 1
                if uiStructure(pid: pid) != before { screenChanged = true; labelFound = false }
            }
            return ["kind": "action", "action": "batch", "bundleId": bundle, "dispatched": true, "verified": false, "sequence": ["completedSteps": completed, "totalSteps": steps.count]]
        case "perform_action":
            let element = try snapshot.element(p.elementId); let action = try required(p.accessibilityAction, "accessibilityAction")
            var names: CFArray?; try axCheck(AXUIElementCopyActionNames(element, &names))
            let advertisedNames = names as? [String] ?? []
            let titled = advertisedNames.filter { actionName($0) == action }
            guard let advertised = advertisedNames.first(where: { $0 == action }) ?? (titled.count == 1 ? titled[0] : nil) else {
                throw ComputerError("unsupported_action", titled.isEmpty ? "Action was not advertised by the selected element." : "The element has \(titled.count) actions titled \(bounded(action, 128)); click it or use another action.")
            }
            // Actions that open UI (a sheet, a menu) hold the reply like a press; others fail as uncertain on timeout.
            let opensUI = [kAXPressAction, kAXPickAction, kAXShowMenuAction].contains(action)
            let beforeOpen = action == "AXOpen" ? openState(pid: pid) : []
            do {
                try performAXAction(element, advertised, press: opensUI)
            } catch let error as ComputerError where error.code == "unsupported_action" && action == "AXOpen" {
                // Finder and file panels advertise AXOpen on files and folders and answer it with a refusal, yet
                // often open the item a moment later. Only a folder that did not open is redone as a double-click: a
                // file's app can take longer to come up, and opening it twice could run it twice. The double-click
                // needs the app in front and stands in only where it lands on this element.
                var waited = 0
                while openState(pid: pid) == beforeOpen && waited < 12 { try await Task.sleep(for: .milliseconds(50)); waited += 1 }
                if openState(pid: pid) != beforeOpen { inputDispatched = true; break }
                guard (attribute(element, kAXURLAttribute) as? URL)?.hasDirectoryPath == true,
                      NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, pointerLands(on: element) else { throw error }
                try await pointerClick(p, app: app, snapshot: snapshot, button: "left", count: 2)
            }
            if action == kAXPressAction || action == kAXPickAction { try await completeMenuPress(element, pid: pid) }
        case "set_value":
            let element = try snapshot.element(p.elementId); let value = try required(p.value, "value")
            guard value.utf16.count <= 32000 else { throw ComputerError("invalid_arguments", "Value exceeds 32000 UTF-16 units.") }
            var writable: DarwinBoolean = false; try axCheck(AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &writable))
            if !writable.boolValue, attribute(element, kAXRoleAttribute) as? String == kAXPopUpButtonRole {
                verified = try await choosePopUpOption(element, title: value, pid: pid)
            } else {
                guard writable.boolValue else { throw ComputerError("unsupported_action", "This element does not support setting its value; click it and use type_text instead.") }
                // Finder accepts a new value on a file's name field in its list and shows it, but renames nothing on disk;
                // only its rename editor, which holds keyboard focus, renames. Its search and Go to Folder fields are not in a row.
                if bundle == "com.apple.finder", attribute(element, kAXRoleAttribute) as? String == kAXTextFieldRole,
                   attribute(element, kAXFocusedAttribute) as? Bool != true, ancestor(of: element, role: kAXRowRole) != nil {
                    throw ComputerError("unsupported_action", "Finder renames a file only through its rename editor: select the item, press Return to open the editor, type the new name, and press Return.")
                }
                try dispatchAX(element) { AXUIElementSetAttributeValue($0, kAXValueAttribute as CFString, value as CFString) }
            }
        case "click":
            let button = p.button ?? "left"; let count = p.clickCount ?? 1
            guard ["left", "right"].contains(button), (1...3).contains(count) else { throw ComputerError("invalid_arguments", "Invalid button or clickCount.") }
            var pressed = false
            if p.elementId != nil && button == "left" && count == 1, let element = try? snapshot.element(p.elementId), axActions(element).contains(kAXPressAction) {
                do {
                    try performAXAction(element, kAXPressAction, press: true)
                    try await completeMenuPress(element, pid: pid)
                    pressed = true
                } catch let error as ComputerError where error.code == "unsupported_action" {
                    // The element refused its advertised press before the app saw it; a pointer click stands in.
                    guard pointerLands(on: element) else {
                        throw ComputerError("unsupported_action", "The element refused a press, and a pointer click could not be confirmed to land on it. If another window covers it, retry with activateFirst: true; otherwise use another of its actions, clickCount 2, or a coordinate click.")
                    }
                }
            }
            if !pressed { try await pointerClick(p, app: app, snapshot: snapshot, button: button, count: count) }
        case "type_text", "input_sequence":
            // Without an elementId, text goes to whatever field holds keyboard focus, as a typing user's would.
            var element = try p.elementId == nil ? focusedElement(pid: pid) : snapshot.element(p.elementId)
            // A key that just opened a sheet or panel, such as Go to Folder, can leave focus on its way to the new field.
            if p.elementId == nil {
                for _ in 0..<10 where !takesText(element) {
                    try await Task.sleep(for: .milliseconds(50))
                    element = (try? focusedElement(pid: pid)) ?? element
                }
            }
            let steps = request.method == "type_text" ? [Parameters(action: "type_text", text: try required(p.text, "text"))] : try required(p.steps, "steps")
            try validateInputSteps(steps)
            let root = AXUIElementCreateApplication(pid)
            // Keystrokes go to whatever holds keyboard focus: a text control (terminals included, read-only
            // or not), or a container whose focused editor already holds it, such as a web composer.
            let targetTakesText = takesText(element)
            guard targetTakesText || attribute(root, kAXFocusedUIElementAttribute).map({ holdsFocus($0, element) }) == true else {
                throw ComputerError("unsupported_action", "This element does not take text. Type into a text field, text area, combo box or date field, or use press_key for shortcuts.")
            }
            if request.method == "input_sequence", p.activateFirst == true { try await activate(app) }
            // Activation can move focus, so whether the editor holds it is read after activating.
            if attribute(root, kAXFocusedUIElementAttribute).map({ holdsFocus($0, element) }) != true {
                try axCheck(AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue))
                // Focus can settle asynchronously; slow apps get 250 ms before any click is considered.
                for _ in 0..<5 {
                    try await Task.sleep(for: .milliseconds(50))
                    if attribute(root, kAXFocusedUIElementAttribute).map({ holdsFocus($0, element) }) == true { break }
                }
                // Some apps (SwiftUI sheets such as Clock's city search) ignore an Accessibility focus
                // request; in a foreground app the field is focused the way a user would, by clicking it.
                if app.isActive, attribute(root, kAXFocusedUIElementAttribute).map({ holdsFocus($0, element) }) != true {
                    // Select-all as the first step replaces the whole value, so where the click put the caret is moot.
                    let selectsAll = try steps.first.map { $0.action == "press_key" ? try parseKey(required($0.key, "key")).isSelectAll : false } ?? false
                    try await focusByClicking(element, pid: pid, snapshot: snapshot, caretIrrelevant: selectsAll)
                }
            }
            let observedWindows = snapshot.observedWindows()
            // The first editor found holding focus receives the whole input, so text never follows focus elsewhere.
            var editor: AXUIElement?
            func validateFocus() throws {
                try checkCancellation()
                // The editor must still sit in an observed window (or a dialog above it) at the observed frame.
                guard containingWindow(element).map({ acceptsInput($0, observed: observedWindows) }) ?? windowlessEditorInside(element, pid: pid, observed: observedWindows) else {
                    throw ComputerError("stale_window", "The editor's window moved or is not an observed window; observe again.")
                }
                guard let current = attribute(root, kAXFocusedUIElementAttribute), holdsFocus(current, element), editor.map({ CFEqual($0, current) }) ?? true else { throw ComputerError("focus_changed", "The exact editor is no longer focused; remaining input was not dispatched. Observe again.") }
                // Keystrokes land on the focused element, so it (or the text control targeted) must take text.
                let receiver = unsafeBitCast(current, to: AXUIElement.self)
                // The first focused editor receives all input, so its secure ancestry is checked once.
                if editor == nil { try requireNonSecure(receiver) }
                guard targetTakesText || takesText(receiver) else { throw ComputerError("unsupported_action", "Keyboard focus is not in a text input; no text was sent. Click into the text field, or use press_key for shortcuts.") }
                editor = receiver
            }
            // AX focus requests and app activation may settle asynchronously. Wait without
            // posting input or requesting focus again; every eventual input keeps the same guard.
            for attempt in 0..<10 {
                do { try validateFocus(); break }
                catch let error as ComputerError where error.code == "focus_changed" {
                    if attempt < 9 { try await Task.sleep(for: .milliseconds(50)) }
                    else if !app.isActive && !inputDispatched { throw ComputerError("activation_required", "No input was dispatched. This background app does not expose the exact keyboard focus target. Call activate_app for this bundle, then get_app_state and retry using the fresh editor reference.", dispatchState: "not_started") }
                    else { throw error }
                }
            }
            try validateFocus()
            if steps.contains(where: { $0.action == "type_text" }) { try requireAppleMenuClosed(pid: pid) }
            var completed = 0
            var dispatched = false
            do {
                for step in steps {
                    try validateFocus()
                    if step.action == "type_text" {
                        for character in step.text! {
                            try validateFocus()
                            dispatched = true
                            try postKey(pid: pid, code: 0, text: String(character))
                        }
                    } else {
                        try sendEditorKey(element: element, pid: pid, chord: try parseKey(step.key!))
                        dispatched = true
                    }
                    completed += 1
                    if completed < steps.count, step.action == "press_key", try keyMayChangeFocus(step.key!) {
                        throw ComputerError("focus_changed", "A focus-changing key ended the sequence; remaining input was not dispatched.")
                    }
                    try await Task.sleep(for: .milliseconds(80))
                }
            } catch {
                if request.method != "input_sequence" || !dispatched { throw error }
                let message = (error as? ComputerError)?.message ?? "Input interrupted; current step outcome is unknown."
                return ["kind": "action", "action": request.method, "bundleId": bundle, "dispatched": true, "verified": false, "sequence": ["completedSteps": completed, "totalSteps": steps.count, "error": message + " Do not retry the sequence; observe the app first."]]
            }
            if request.method == "input_sequence" { return ["kind": "action", "action": request.method, "bundleId": bundle, "dispatched": true, "verified": false, "sequence": ["completedSteps": completed, "totalSteps": steps.count]] }
        case "press_key":
            // Without a windowId the key goes to whichever observed window has focus.
            let frame = try p.windowId.map { windowId in
                let frame = try windowRect(windowId, pid: pid)
                guard snapshot.windowFrames[windowId] == frame else { throw ComputerError("stale_window", "Observe the target window again.") }
                return frame
            }
            let root = AXUIElementCreateApplication(pid)
            // A targeted key first moves keyboard focus to that element, as clicking into it would.
            if let elementId = p.elementId {
                let element = try snapshot.element(elementId)
                if attribute(root, kAXFocusedUIElementAttribute).map({ holdsFocus($0, element) }) != true {
                    try axCheck(AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue))
                }
                // Focus can settle asynchronously; the key is sent only once this element holds it.
                var focused = false
                for _ in 0..<10 {
                    try checkCancellation()
                    if attribute(root, kAXFocusedUIElementAttribute).map({ holdsFocus($0, element) }) == true { focused = true; break }
                    try await Task.sleep(for: .milliseconds(50))
                }
                guard focused else { throw ComputerError("focus_changed", "The element did not take keyboard focus; no key was sent. Observe again.") }
            }
            // Keys go to the app's key window: the observed window, or a dialog, panel or popover above it,
            // but never another document window the snapshot did not observe.
            let targets: [(element: AXUIElement, frame: CGRect)]
            if let windowId = p.windowId, let frame { targets = snapshot.windowElements[windowId].map { [($0, frame)] } ?? [] }
            else { targets = snapshot.observedWindows() }
            if let rawWindow = attribute(root, kAXFocusedWindowAttribute), CFGetTypeID(rawWindow) == AXUIElementGetTypeID() {
                guard acceptsInput(unsafeBitCast(rawWindow, to: AXUIElement.self), observed: targets) else { throw ComputerError("focus_failed", "Another document window has keyboard focus; observe that window and target it instead.") }
            } else {
                guard let rawFocused = attribute(root, kAXFocusedUIElementAttribute), CFGetTypeID(rawFocused) == AXUIElementGetTypeID(),
                      windowlessEditorInside(unsafeBitCast(rawFocused, to: AXUIElement.self), pid: pid, observed: targets) else {
                    throw ComputerError("focus_failed", "The app has no focused window to receive keys; click a window or call activate_app, then observe again.")
                }
            }
            if let focused = attribute(root, kAXFocusedUIElementAttribute), CFGetTypeID(focused) == AXUIElementGetTypeID() { try requireNonSecure(unsafeBitCast(focused, to: AXUIElement.self)) }
            let chord = try parseKey(required(p.key, "key"))
            var selectedAll = false
            if chord.isSelectAll, let rawFocused = attribute(root, kAXFocusedUIElementAttribute), CFGetTypeID(rawFocused) == AXUIElementGetTypeID() {
                let element = unsafeBitCast(rawFocused, to: AXUIElement.self)
                var settable: DarwinBoolean = false
                if AXUIElementIsAttributeSettable(element, kAXSelectedTextRangeAttribute as CFString, &settable) == .success, settable.boolValue, let value = attribute(element, kAXValueAttribute) as? String {
                    var range = CFRange(location: 0, length: value.utf16.count)
                    if let selectedRange = AXValueCreate(.cfRange, &range) { try dispatchAX(element) { AXUIElementSetAttributeValue($0, kAXSelectedTextRangeAttribute as CFString, selectedRange) }; selectedAll = true }
                }
            }
            if !selectedAll { try postChord(pid: pid, chord: chord) }
        case "scroll":
            try await coordinateAction { dispatch in
                let position = try point(p, app: app, snapshot: snapshot); let dx = p.deltaX ?? 0; let dy = p.deltaY ?? 0
                guard dx.isFinite, dy.isFinite, abs(dx) <= 10000, abs(dy) <= 10000 else { throw ComputerError("invalid_arguments", "Scroll deltas exceed bounds.") }
                guard let event = CGEvent(scrollWheelEvent2Source: CGEventSource(stateID: .privateState), units: .pixel, wheelCount: 2, wheel1: Int32(-dy), wheel2: Int32(-dx), wheel3: 0) else { throw ComputerError("input_failed", "Could not create scroll event.") }
                // Coordinates are window-local to the requested (or selected) window; an element targets its own.
                let windowID = try required(p.windowId ?? p.elementId.flatMap { snapshot.windowId(holding: try snapshot.element($0)) } ?? snapshot.selectedWindowId, "windowId")
                let frame = try required(snapshot.windowFrames[windowID], "window frame")
                try requireForegroundTarget(pid: pid, windowID: windowID, window: try required(snapshot.windowElements[windowID], "observed window"), point: position, frame: frame)
                event.location = position; dispatch.willDispatch(); event.post(tap: .cghidEventTap)
            }
        case "drag":
            try await coordinateAction { dispatch in
                let start = try point(p, app: app, snapshot: snapshot); let end = try point(p, app: app, snapshot: snapshot, end: true)
                let windowID = try required(p.windowId ?? snapshot.selectedWindowId, "windowId"); let frame = try required(snapshot.windowFrames[windowID], "window frame")
                try postMouse(pid: pid, type: .leftMouseDown, point: start, button: .left, windowID: windowID, window: snapshot.windowElements[windowID], frame: frame, dispatch: dispatch)
                var lastPoint = start
                defer { try? postMouse(pid: pid, type: .leftMouseUp, point: lastPoint, button: .left, windowID: windowID, window: snapshot.windowElements[windowID], frame: frame, release: true, dispatch: dispatch) }
                cursor.show(at: end, in: pid, press: false)
                try await Task.sleep(for: .milliseconds(10))
                for step in 1...10 {
                    try checkCancellation()
                    let amount = CGFloat(step) / 10
                    let position = CGPoint(x: start.x + (end.x - start.x) * amount, y: start.y + (end.y - start.y) * amount)
                    try postMouse(pid: pid, type: .leftMouseDragged, point: position, button: .left, windowID: windowID, window: snapshot.windowElements[windowID], frame: frame, dispatch: dispatch)
                    lastPoint = position
                    try await Task.sleep(for: .milliseconds(10))
                }
            }
        default: throw ComputerError("unknown_method", "Unknown method.")
        }
        await settle(pid: pid)
        return ["kind": "action", "action": request.method, "bundleId": bundle, "dispatched": true, "verified": verified]
    }
}
/// Gives the app a moment to render input, then waits while its window structure is still changing
/// (a sheet or menu animating in), so the follow-up observation shows the result: 150 ms to 430 ms.
/// The input has already been sent, so Stop is honored by the next step rather than reported here.
func settle(pid: pid_t) async {
    try? await Task.sleep(for: .milliseconds(110))
    var last = uiStructure(pid: pid)
    for _ in 0..<8 {
        try? await Task.sleep(for: .milliseconds(40))
        let current = uiStructure(pid: pid)
        if current == last { return }
        last = current
    }
}
/// What opening an item changes: the front app, the app's window structure and the focused window's title, which
/// is all that changes when Finder shows another folder in the same window.
func openState(pid: pid_t) -> [String] {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.1)
    let window = attribute(root, kAXFocusedWindowAttribute).flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? unsafeBitCast($0, to: AXUIElement.self) : nil }
    if let window { AXUIElementSetMessagingTimeout(window, 0.1) }
    let title = window.flatMap { attribute($0, kAXTitleAttribute) as? String } ?? ""
    return [String(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0), title] + uiStructure(pid: pid).map(String.init)
}
/// The app's window structure by identity: its on-screen windows (sheets, menus and popovers are
/// windows of their own), the focused window, and that window's direct content, where a sheet sits.
/// Identities rather than counts, so switching one open menu or sheet for another still registers.
func uiStructure(pid: pid_t) -> [Int] {
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.1)
    var structure = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? [])
        .filter { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid }
        .compactMap { ($0[kCGWindowNumber as String] as? NSNumber)?.intValue }
        .sorted()
    if let raw = attribute(root, kAXFocusedWindowAttribute), CFGetTypeID(raw) == AXUIElementGetTypeID() {
        structure.append(Int(bitPattern: UInt(CFHash(raw))))
        let (children, _) = pagedElements(unsafeBitCast(raw, to: AXUIElement.self), name: kAXChildrenAttribute, limit: 64)
        structure.append(contentsOf: children.map { Int(bitPattern: UInt(CFHash($0))) })
    }
    return structure
}
func nextLine() throws -> String? {
    var bytes = [UInt8](); bytes.reserveCapacity(4096)
    var oversized = false
    while true {
        let value = getchar()
        if value == EOF { if bytes.isEmpty && !oversized { return nil }; break }
        if value == 10 { break }
        if bytes.count < 128 * 1024 { bytes.append(UInt8(value)) } else { oversized = true }
    }
    if oversized { throw ComputerError("invalid_request", "Request exceeds 128 KiB.") }
    guard let line = String(bytes: bytes, encoding: .utf8) else { throw ComputerError("invalid_request", "Request is not UTF-8.") }
    return line
}
// The receiver accepts at most 16 MiB per JSON line, including the result envelope.
func encodeReply(_ response: [String: Any]) throws -> Data {
    let limit = 16 * 1024 * 1024
    func encode(_ value: [String: Any]) throws -> Data {
        // JSONSerialization raises an Objective-C exception, which Swift cannot catch, on a NaN or infinite number.
        guard JSONSerialization.isValidJSONObject(value) else {
            throw ComputerError("reply_unencodable", "The reply held a value JSON cannot represent.")
        }
        return try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    }
    let original = try encode(response)
    if original.count <= limit { return original }
    if var result = response["result"] as? [String: Any] {
        let nested = result["kind"] as? String == "action"
        if var state = nested ? result["observation"] as? [String: Any] : result,
           state["kind"] as? String == "state" {
            state["truncated"] = true
            if state.removeValue(forKey: "screenshot") != nil {
                state["screenshotError"] = "Screenshot omitted to fit the native reply size limit."
            }
            func reply(_ snapshot: [String: Any]) throws -> Data {
                var envelope = response
                if nested { result["observation"] = snapshot; envelope["result"] = result }
                else { envelope["result"] = snapshot }
                return try encode(envelope)
            }
            let withoutImage = try reply(state)
            if withoutImage.count <= limit { return withoutImage }
            if let nodes = state["nodes"] as? [[String: Any]] {
                var low = 0; var high = nodes.count
                state["nodes"] = [] as [[String: Any]]
                var best = try reply(state)
                while low < high {
                    let count = (low + high + 1) / 2
                    let prefix = Array(nodes.prefix(count))
                    let ids = Set(prefix.compactMap { $0["elementId"] as? String })
                    state["nodes"] = prefix.map { node in
                        var kept = node
                        if let parent = kept["parentId"] as? String, !ids.contains(parent) { kept.removeValue(forKey: "parentId") }
                        return kept
                    }
                    let encoded = try reply(state)
                    if encoded.count <= limit { low = count; best = encoded }
                    else { high = count - 1 }
                }
                if best.count <= limit { return best }
            }
        }
        if nested {
            result.removeValue(forKey: "observation")
            result["observationError"] = "Observation omitted to fit the native reply size limit."
            var envelope = response; envelope["result"] = result
            let encoded = try encode(envelope)
            if encoded.count <= limit { return encoded }
        }
    }
    return try encode(["id": response["id"] ?? "invalid-request", "error": ["code": "response_too_large", "message": "Native reply exceeded its size limit; inspect the app before repeating an action."]])
}
#if !COMPUTER_USE_TEST
@main
struct Main {
    @MainActor static func main() async {
        signal(SIGTERM) { _ in cancellationRequested = 1 }
        signal(SIGINT) { _ in cancellationRequested = 1 }
        let driver = Driver()
        while cancellationRequested == 0 {
            var id = "invalid-request"
            var response: [String: Any]
            do {
                // Read off the main thread, whose run loop then keeps the agent cursor's window up to date.
                guard let line = try await Task.detached(operation: { try nextLine() }).value else { break }
                let request = try JSONDecoder().decode(Request.self, from: Data(line.utf8)); id = request.id
                guard !id.isEmpty, id.utf8.count <= 128 else { throw ComputerError("invalid_request", "Request ID must contain 1 to 128 bytes.") }
                response = ["id": id, "result": try await driver.execute(request)]
            } catch let error as ComputerError {
                var details: [String: Any] = ["code": error.code, "message": error.message]
                if let dispatchState = error.dispatchState { details["dispatchState"] = dispatchState }
                response = ["id": id, "error": details]
            }
            catch { response = ["id": id, "error": ["code": "request_failed", "message": bounded(String(describing: error), 2000)]] }
            let data: Data?
            do { data = try encodeReply(response) } catch let error as ComputerError {
                data = try? encodeReply(["id": id, "error": ["code": error.code, "message": error.message]])
            } catch { data = nil }
            if let data { FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10])) }
        }
    }
}

#endif
