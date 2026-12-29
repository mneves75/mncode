#if canImport(ActivityKit)
public import ActivityKit
#endif
internal import Foundation
internal import NitroModules
internal import UIKit
#if canImport(WidgetKit)
internal import WidgetKit
#endif

/// Wire-compatible with T3 Connect's relay APNs Live Activity pushes (`content-state: { name, props }`).
#if canImport(ActivityKit)
@available(iOS 16.2, *)
public struct LiveActivityAttributes: ActivityAttributes {
  public var url: String?

  public struct ContentState: Codable, Hashable, Sendable {
    public var name: String
    public var props: String?

    public init(name: String, props: String?) {
      self.name = name
      self.props = props
    }
  }

  public init(url: String? = nil) {
    self.url = url
  }
}
#endif

/// Shared App Group container (`group.com.t3tools.nitrotrial`) for WidgetKit snapshots and Share Extension handoffs.
enum T3AppGroupStore {
  static let suiteName = "group.com.t3tools.nitrotrial"
  static let incomingShareKey = "t3.incomingShare.payloads"

  private static let widgetQueue = DispatchQueue(
    label: "com.t3tools.nitrotrial.widget-snapshots",
    qos: .utility
  )
  private static let lock = NSLock()
  private static var lastPublishedJsonByKind: [String: String] = [:]

  private static func defaults() -> UserDefaults? {
    UserDefaults(suiteName: suiteName)
  }

  private static func widgetKey(for kind: String) -> String {
    "t3.widget.\(kind)"
  }

  private static func widgetExpiryKey(for kind: String) -> String {
    "t3.widget.\(kind).expiries"
  }

  static func hasInstalledWidget(kind: String) async -> Bool {
    #if canImport(WidgetKit)
    return await withCheckedContinuation { continuation in
      WidgetCenter.shared.getCurrentConfigurations { result in
        switch result {
        case .success(let widgets):
          continuation.resume(returning: widgets.contains { $0.kind == kind })
        case .failure:
          continuation.resume(returning: true)
        }
      }
    }
    #else
    return true
    #endif
  }

  /// One key per widget, written by the widget extension's toggle and counter intents, so a write
  /// never rewrites another widget's taps. See `readHomeWidgetEdits` in the spec.
  static let homeWidgetEditsPrefix = "t3.widget.HomeWidget.edits."

  static func readHomeWidgetEdits() -> String {
    guard let defaults = UserDefaults(suiteName: suiteName) else { return "{}" }
    var edits: [String: Any] = [:]
    for (name, value) in defaults.dictionaryRepresentation()
    where name.hasPrefix(homeWidgetEditsPrefix) {
      guard let raw = value as? String,
        let edit = try? JSONSerialization.jsonObject(with: Data(raw.utf8))
      else { continue }
      edits[String(name.dropFirst(homeWidgetEditsPrefix.count))] = edit
    }
    guard let data = try? JSONSerialization.data(withJSONObject: edits) else { return "{}" }
    return String(decoding: data, as: UTF8.self)
  }

  static func removeHomeWidgetEdits(_ keys: [String], revs: [Double]) {
    guard let defaults = UserDefaults(suiteName: suiteName) else { return }
    for (key, rev) in zip(keys, revs) {
      let name = homeWidgetEditsPrefix + key
      guard let raw = defaults.string(forKey: name),
        let edit = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
        (edit["rev"] as? NSNumber)?.doubleValue == rev
      else { continue }
      defaults.removeObject(forKey: name)
    }
  }

  static func setWidgetSnapshot(kind: String, json: String, expiryTimestampsMs: [Double]) {
    let shouldPublish: Bool = lock.withLock {
      if lastPublishedJsonByKind[kind] == json { return false }
      lastPublishedJsonByKind[kind] = json
      return true
    }
    guard shouldPublish else { return }

    widgetQueue.async {
      guard let defaults = defaults() else { return }
      defaults.set(json, forKey: widgetKey(for: kind))
      defaults.set(expiryTimestampsMs, forKey: widgetExpiryKey(for: kind))
      #if canImport(WidgetKit)
      WidgetCenter.shared.reloadTimelines(ofKind: kind)
      #endif
    }
  }

  static func getIncomingSharePayloads() -> [IncomingSharePayload] {
    guard let defaults = defaults(),
      let raw = defaults.string(forKey: incomingShareKey),
      let data = raw.data(using: .utf8),
      let array = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    else { return [] }

    return array.compactMap { item in
      guard let shareType = item["shareType"] as? String,
        let value = item["value"] as? String
      else { return nil }
      let mimeType = item["mimeType"] as? String ?? ""
      let originalName = item["originalName"] as? String ?? ""
      let sizeBytes: Double
      if let num = item["sizeBytes"] as? NSNumber {
        sizeBytes = num.doubleValue
      } else {
        sizeBytes = -1
      }
      return IncomingSharePayload(
        shareType: shareType,
        value: value,
        mimeType: mimeType,
        originalName: originalName,
        sizeBytes: sizeBytes
      )
    }
  }

  static func clearIncomingSharePayloads() {
    defaults()?.removeObject(forKey: incomingShareKey)
  }

  static func removeFileAtUri(_ uri: String) async {
    guard let url = URL(string: uri), url.isFileURL else { return }
    let standardized = url.standardizedFileURL.resolvingSymlinksInPath()
    let allowedRoots: [URL] = [
      try? FileManager.default.url(
        for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: false
      ),
      FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: suiteName)?
        .appendingPathComponent("incoming-share", isDirectory: true),
    ].compactMap { $0?.standardizedFileURL.resolvingSymlinksInPath() }

    let isOwned = allowedRoots.contains { root in
      let prefix = root.path.hasSuffix("/") ? root.path : root.path + "/"
      return standardized.path.hasPrefix(prefix) && standardized.path.count > prefix.count
    }
    guard isOwned else { return }
    try? FileManager.default.removeItem(at: standardized)
  }
}

/// Manages iOS ActivityKit Live Activities for `AgentActivity`.
final class T3LiveActivityManager: @unchecked Sendable {
  static let shared = T3LiveActivityManager()
  private static let activityName = "AgentActivity"

  private let lock = NSLock()
  private var pushTokenListener: (any Callback<(String, String), Void>)?
  private var observerTasks: [String: Task<Void, Never>] = [:]

  func areLiveActivitiesEnabled() -> Bool {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      return ActivityAuthorizationInfo().areActivitiesEnabled
    }
    #endif
    return false
  }

  func setPushTokenListener(_ listener: (any Callback<(String, String), Void>)?) {
    lock.withLock { pushTokenListener = listener }
  }

  func dismissEnded() {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      for activity in Activity<LiveActivityAttributes>.activities
      where activity.content.state.name == Self.activityName && activity.activityState == .ended {
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
      }
    }
    #endif
  }

  func activeIds() -> [String] {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      let activities = Activity<LiveActivityAttributes>.activities.filter {
        $0.content.state.name == Self.activityName
          && ($0.activityState == .active || $0.activityState == .stale)
      }
      for activity in activities {
        observePushTokens(for: activity)
      }
      return activities.map(\.id)
    }
    #endif
    return []
  }

  func pushToken(for activityId: String) -> String? {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      guard
        let activity = Activity<LiveActivityAttributes>.activities.first(where: {
          $0.id == activityId
        }),
        let tokenData = activity.pushToken
      else { return nil }
      return Self.hex(tokenData)
    }
    #endif
    return nil
  }

  func start(propsJson: String, staleDateMs: Double) async -> String? {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
      dismissEnded()
      let state = LiveActivityAttributes.ContentState(name: Self.activityName, props: propsJson)
      let staleDate: Date? = staleDateMs > 0 ? Date(timeIntervalSince1970: staleDateMs / 1000.0) : nil
      do {
        let activity = try Activity.request(
          attributes: LiveActivityAttributes(url: nil),
          content: ActivityContent(state: state, staleDate: staleDate),
          pushType: .token
        )
        observePushTokens(for: activity)
        return activity.id
      } catch {
        return nil
      }
    }
    #endif
    return nil
  }

  func update(activityId: String, propsJson: String, staleDateMs: Double) async {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      guard
        let activity = Activity<LiveActivityAttributes>.activities.first(where: {
          $0.id == activityId
        })
      else { return }
      let state = LiveActivityAttributes.ContentState(name: Self.activityName, props: propsJson)
      let staleDate: Date? = staleDateMs > 0 ? Date(timeIntervalSince1970: staleDateMs / 1000.0) : nil
      await activity.update(ActivityContent(state: state, staleDate: staleDate))
    }
    #endif
  }

  func endAll() async {
    #if canImport(ActivityKit)
    if #available(iOS 16.2, *) {
      let activities = Activity<LiveActivityAttributes>.activities.filter {
        $0.content.state.name == Self.activityName
      }
      for activity in activities {
        cancelObserver(for: activity.id)
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }
    #endif
  }

  #if canImport(ActivityKit)
  @available(iOS 16.2, *)
  private func observePushTokens(for activity: Activity<LiveActivityAttributes>) {
    let activityId = activity.id
    let alreadyObserving = lock.withLock { observerTasks[activityId] != nil }
    guard !alreadyObserving else { return }

    let task = Task { [weak self] in
      for await tokenData in activity.pushTokenUpdates {
        guard let self else { return }
        let token = Self.hex(tokenData)
        let listener = self.lock.withLock { self.pushTokenListener }
        listener?.callAndForget(activityId, token)
      }
      self?.cancelObserver(for: activityId)
    }
    lock.withLock { observerTasks[activityId] = task }
  }
  #endif

  private func cancelObserver(for activityId: String) {
    let task = lock.withLock { observerTasks.removeValue(forKey: activityId) }
    task?.cancel()
  }

  private static func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }
}

/// Manages iOS Home Screen Quick Actions (`UIApplicationShortcutItem`).
enum T3AppShortcutsManager {
  static func setShortcuts(_ items: [AppShortcutItem]) {
    let snapshot = items
    DispatchQueue.main.async {
      UIApplication.shared.shortcutItems = snapshot.map { item in
        let symbolName = item.icon.isEmpty
          ? (item.id == "new-task" ? "square.and.pencil" : "text.bubble")
          : item.icon
        let icon = UIApplicationShortcutIcon(systemImageName: symbolName)
        return UIApplicationShortcutItem(
          type: item.id,
          localizedTitle: item.title,
          localizedSubtitle: item.subtitle.isEmpty ? nil : item.subtitle,
          icon: icon,
          userInfo: ["href": item.href as NSSecureCoding]
        )
      }
    }
  }
}

/// App Group push dismissal ledger with 24-hour TTL and no count-based eviction.
public enum T3PushDismissalLedger {
  private static let storageKey = "t3.push.dismissalLedger.v1"
  private static let ttlSeconds: TimeInterval = 24 * 60 * 60
  private static let lock = NSLock()

  private struct Entry: Codable {
    var environmentId: String
    var notificationId: String
    var notificationEpoch: Int
    var notificationSeq: Int
    var dismissedAt: String
  }

  private static let isoFormatter: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()

  private static let fallbackIsoFormatter = ISO8601DateFormatter()

  private static func parseDate(_ value: String) -> Date? {
    isoFormatter.date(from: value) ?? fallbackIsoFormatter.date(from: value)
  }

  private static func defaults() -> UserDefaults? {
    UserDefaults(suiteName: T3AppGroupStore.suiteName)
  }

  private static func loadEntries(now: Date) -> [Entry] {
    guard
      let raw = defaults()?.string(forKey: storageKey),
      let data = raw.data(using: .utf8),
      let entries = try? JSONDecoder().decode([Entry].self, from: data)
    else { return [] }
    return entries.filter { entry in
      guard let date = parseDate(entry.dismissedAt) else { return false }
      return now.timeIntervalSince(date) < ttlSeconds
    }
  }

  public static func readJson() -> String {
    lock.withLock {
      defaults()?.string(forKey: storageKey) ?? "[]"
    }
  }

  public static func writeJson(_ json: String) {
    lock.withLock {
      defaults()?.set(json, forKey: storageKey)
    }
  }

  public static func record(
    environmentId: String,
    notificationId: String,
    epoch: Int,
    seq: Int,
    dismissedAtIso: String? = nil
  ) {
    lock.withLock {
      let now = Date()
      var entries = loadEntries(now: now)
      let timestamp = dismissedAtIso ?? isoFormatter.string(from: now)
      if let idx = entries.firstIndex(where: {
        $0.environmentId == environmentId && $0.notificationId == notificationId
      }) {
        let existing = entries[idx]
        let isNewer =
          epoch > existing.notificationEpoch
          || (epoch == existing.notificationEpoch && seq >= existing.notificationSeq)
        if isNewer {
          entries[idx] = Entry(
            environmentId: environmentId,
            notificationId: notificationId,
            notificationEpoch: epoch,
            notificationSeq: seq,
            dismissedAt: timestamp
          )
        }
      } else {
        entries.append(
          Entry(
            environmentId: environmentId,
            notificationId: notificationId,
            notificationEpoch: epoch,
            notificationSeq: seq,
            dismissedAt: timestamp
          )
        )
      }
      if let data = try? JSONEncoder().encode(entries), let json = String(data: data, encoding: .utf8) {
        defaults()?.set(json, forKey: storageKey)
      }
    }
  }

  public static func isDismissed(
    environmentId: String,
    notificationId: String,
    epoch: Int,
    seq: Int
  ) -> Bool {
    lock.withLock {
      let entries = loadEntries(now: Date())
      return entries.contains { entry in
        guard entry.environmentId == environmentId && entry.notificationId == notificationId else {
          return false
        }
        if entry.notificationEpoch != epoch { return entry.notificationEpoch > epoch }
        return entry.notificationSeq >= seq
      }
    }
  }
}

/// App Group push seal key store shared with ReactNitroNotificationService.
public enum T3PushKeyStore {
  private static let service = "com.t3tools.nitrotrial.push-seal-key"
  private static let accessGroup = T3AppGroupStore.suiteName

  private static func defaultsKey(_ environmentId: String) -> String {
    "t3.push.sealKey.\(environmentId)"
  }

  public static func setKey(environmentId: String, base64Key: String?) {
    let baseQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: environmentId,
    ]
    var groupedQuery = baseQuery
    groupedQuery[kSecAttrAccessGroup as String] = accessGroup
    SecItemDelete(groupedQuery as CFDictionary)
    SecItemDelete(baseQuery as CFDictionary)
    guard let base64Key, !base64Key.isEmpty, let data = base64Key.data(using: .utf8) else {
      UserDefaults(suiteName: T3AppGroupStore.suiteName)?.removeObject(forKey: defaultsKey(environmentId))
      return
    }
    var addQuery = groupedQuery
    addQuery[kSecValueData as String] = data
    addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(addQuery as CFDictionary, nil)
    if status != errSecSuccess {
      UserDefaults(suiteName: T3AppGroupStore.suiteName)?.set(base64Key, forKey: defaultsKey(environmentId))
    } else {
      UserDefaults(suiteName: T3AppGroupStore.suiteName)?.removeObject(forKey: defaultsKey(environmentId))
    }
  }

  public static func readKey(environmentId: String) -> String? {
    let baseQuery: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: environmentId,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var groupedQuery = baseQuery
    groupedQuery[kSecAttrAccessGroup as String] = accessGroup
    var result: AnyObject?
    if SecItemCopyMatching(groupedQuery as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data,
      let value = String(data: data, encoding: .utf8),
      !value.isEmpty
    {
      return value
    }
    return UserDefaults(suiteName: T3AppGroupStore.suiteName)?.string(forKey: defaultsKey(environmentId))
  }
}
