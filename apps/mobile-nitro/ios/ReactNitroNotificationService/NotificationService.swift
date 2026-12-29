import CryptoKit
import Foundation
import Intents
import Security
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttemptContent: UNMutableNotificationContent?

  private static let appGroup = "group.com.t3tools.nitrotrial"
  private static let sealVersion = "openconnect-push-v1"
  private static let keyService = "com.t3tools.nitrotrial.push-seal-key"
  private static let ledgerStorageKey = "t3.push.dismissalLedger.v1"
  private static let ledgerTtlSeconds: TimeInterval = 24 * 60 * 60

  private struct DismissalEntry: Codable {
    var environmentId: String
    var notificationId: String
    var notificationEpoch: Int
    var notificationSeq: Int
    var dismissedAt: String
  }

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    let mutable = (request.content.mutableCopy() as? UNMutableNotificationContent)
      ?? UNMutableNotificationContent()
    self.bestAttemptContent = mutable

    guard
      let sealed = request.content.userInfo["sealed"] as? [String: Any],
      let version = sealed["version"] as? String,
      version == Self.sealVersion,
      let keyId = sealed["keyId"] as? String,
      let nonceEncoded = sealed["nonce"] as? String,
      let ciphertextEncoded = sealed["ciphertext"] as? String
    else {
      contentHandler(mutable)
      return
    }

    let bodyHint = request.content.userInfo["body"] as? [String: Any]
    guard
      let environmentId = (bodyHint?["environmentId"] as? String)
        ?? (request.content.userInfo["environmentId"] as? String),
      let base64Key = Self.readPushSealKey(environmentId: environmentId),
      let keyData = Self.decodeBase64Url(base64Key) ?? Data(base64Encoded: base64Key),
      keyData.count == 32,
      let nonceData = Self.decodeBase64Url(nonceEncoded),
      nonceData.count == 12,
      let combinedCiphertext = Self.decodeBase64Url(ciphertextEncoded),
      combinedCiphertext.count >= 16
    else {
      contentHandler(mutable)
      return
    }

    do {
      let aadData = Data("\(Self.sealVersion):\(environmentId):\(keyId)".utf8)
      let ct = combinedCiphertext.prefix(combinedCiphertext.count - 16)
      let tag = combinedCiphertext.suffix(16)
      let box = try AES.GCM.SealedBox(
        nonce: AES.GCM.Nonce(data: nonceData),
        ciphertext: ct,
        tag: tag
      )
      let plaintext = try AES.GCM.open(
        box,
        using: SymmetricKey(data: keyData),
        authenticating: aadData
      )
      guard
        let decoded = try JSONSerialization.jsonObject(with: plaintext) as? [String: Any]
      else {
        contentHandler(mutable)
        return
      }

      var mergedBody = bodyHint ?? [:]
      mergedBody["environmentId"] = environmentId
      for (k, v) in decoded {
        mergedBody[k] = v
      }

      if let notifId = mergedBody["notificationId"] as? String,
        let epoch = mergedBody["notificationEpoch"] as? Int,
        let seq = mergedBody["notificationSeq"] as? Int,
        Self.isDismissed(environmentId: environmentId, notificationId: notifId, epoch: epoch, seq: seq)
      {
        mutable.sound = nil
        mutable.badge = 0
        mutable.title = ""
        mutable.body = ""
        mutable.userInfo["body"] = mergedBody
        contentHandler(mutable)
        return
      }

      if let title = decoded["title"] as? String {
        mutable.title = title
      }
      if let body = decoded["body"] as? String {
        mutable.body = body
      }
      if let threadId = decoded["threadId"] as? String {
        mutable.threadIdentifier = "\(environmentId):\(threadId)"
      }
      if let category = decoded["category"] as? String,
        ["BOT_APPROVAL", "BOT_PROPOSAL", "THREAD_APPROVAL"].contains(category)
      {
        mutable.categoryIdentifier = category
      } else if decoded["proposalId"] != nil {
        mutable.categoryIdentifier = "BOT_PROPOSAL"
      } else if decoded["inboxItemId"] != nil {
        mutable.categoryIdentifier = "BOT_APPROVAL"
      } else if decoded["requestId"] != nil {
        mutable.categoryIdentifier = "THREAD_APPROVAL"
      }
      mutable.userInfo["body"] = mergedBody

      if let botId = decoded["botId"] as? String,
        let botName = decoded["botName"] as? String
      {
        let botHandle = (decoded["botHandle"] as? String) ?? botId
        let sender = INPerson(
          personHandle: INPersonHandle(value: botHandle, type: .unknown),
          nameComponents: nil,
          displayName: botName,
          image: nil,
          contactIdentifier: nil,
          customIdentifier: botId
        )
        let intent = INSendMessageIntent(
          recipients: nil,
          outgoingMessageType: .outgoingMessageText,
          content: mutable.body,
          speakableGroupName: nil,
          conversationIdentifier: mutable.threadIdentifier.isEmpty ? botId : mutable.threadIdentifier,
          serviceName: "mncode",
          sender: sender,
          attachments: nil
        )
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.donate(completion: nil)
        if let updated = try? mutable.updating(from: intent) as? UNMutableNotificationContent {
          contentHandler(updated)
          return
        }
      }

      contentHandler(mutable)
    } catch {
      contentHandler(mutable)
    }
  }

  override func serviceExtensionTimeWillExpire() {
    if let contentHandler, let bestAttemptContent {
      contentHandler(bestAttemptContent)
    }
  }

  private static func decodeBase64Url(_ input: String) -> Data? {
    var normalized = input
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    let remainder = normalized.count % 4
    if remainder > 0 {
      normalized.append(String(repeating: "=", count: 4 - remainder))
    }
    return Data(base64Encoded: normalized)
  }

  private static func readPushSealKey(environmentId: String) -> String? {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keyService,
      kSecAttrAccount as String: environmentId,
      kSecAttrAccessGroup as String: appGroup,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: AnyObject?
    if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data,
      let value = String(data: data, encoding: .utf8),
      !value.isEmpty
    {
      return value
    }
    return UserDefaults(suiteName: appGroup)?.string(forKey: "t3.push.sealKey.\(environmentId)")
  }

  private static func isDismissed(
    environmentId: String,
    notificationId: String,
    epoch: Int,
    seq: Int
  ) -> Bool {
    guard
      let raw = UserDefaults(suiteName: appGroup)?.string(forKey: ledgerStorageKey),
      let data = raw.data(using: .utf8),
      let entries = try? JSONDecoder().decode([DismissalEntry].self, from: data)
    else { return false }
    let now = Date()
    let isoFractional = ISO8601DateFormatter()
    isoFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let isoPlain = ISO8601DateFormatter()
    return entries.contains { entry in
      guard entry.environmentId == environmentId && entry.notificationId == notificationId else {
        return false
      }
      guard let date = isoFractional.date(from: entry.dismissedAt) ?? isoPlain.date(from: entry.dismissedAt),
        now.timeIntervalSince(date) < ledgerTtlSeconds
      else { return false }
      if entry.notificationEpoch != epoch { return entry.notificationEpoch > epoch }
      return entry.notificationSeq >= seq
    }
  }
}
