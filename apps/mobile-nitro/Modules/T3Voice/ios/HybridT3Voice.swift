internal import AudioToolbox
internal import AVFoundation
internal import Foundation
internal import NitroModules
internal import Speech
internal import UIKit

final class HybridT3Voice: HybridT3VoiceSpec {
  private var recorder: AVAudioRecorder?
  private var sessionConfigured = false

  func microphonePermission() throws -> String {
    switch AVAudioApplication.shared.recordPermission {
    case .granted: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  func requestMicrophonePermission() throws -> any Promise<Bool> {
    return .async { await AVAudioApplication.requestRecordPermission() }
  }

  func configureRecordingSession(allowBluetooth: Bool) throws -> any Promise<Void> {
    return .async {
      let session = AVAudioSession.sharedInstance()
      // Omitting .mixWithOthers adds ~800 ms to setActive(true) on iOS even when idle.
      var options: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .mixWithOthers]
      if allowBluetooth {
        options.insert(.allowBluetoothHFP)
      } else {
        options.insert(.allowBluetoothA2DP)
      }
      try session.setCategory(.playAndRecord, mode: .spokenAudio, options: options)
      try session.setActive(true)
      self.sessionConfigured = true
    }
  }

  func availableInputs() throws -> [VoiceAudioInput] {
    guard let inputs = AVAudioSession.sharedInstance().availableInputs else { return [] }
    return inputs.map { port in
      VoiceAudioInput(uid: port.uid, name: port.portName, type: port.portType.rawValue)
    }
  }

  func setPreferredInput(uid: String) throws -> any Promise<Void> {
    return .async {
      let session = AVAudioSession.sharedInstance()
      if uid.isEmpty {
        try session.setPreferredInput(nil)
        return
      }
      guard let match = session.availableInputs?.first(where: { $0.uid == uid }) else { return }
      try session.setPreferredInput(match)
    }
  }

  func setKeepAwake(enabled: Bool) throws {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = enabled
    }
  }

  func prepareRecording() throws -> any Promise<String> {
    return .async {
      if !self.sessionConfigured {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(
          .playAndRecord, mode: .spokenAudio, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try session.setActive(true)
        self.sessionConfigured = true
      }
      let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("dictation-\(UUID().uuidString).m4a")
      // The format apps/mobile records, which Apple's transcriber reads directly.
      let recorder = try AVAudioRecorder(url: url, settings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC,
        AVSampleRateKey: 16_000,
        AVNumberOfChannelsKey: 1,
        AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
      ])
      recorder.isMeteringEnabled = true
      guard recorder.prepareToRecord() else { throw RuntimeError("Could not prepare the microphone") }
      self.recorder = recorder
      return url.path
    }
  }

  func startRecording() throws {
    guard let recorder else { throw RuntimeError("No recording is prepared") }
    guard recorder.record() else { throw RuntimeError("Could not start recording") }
  }

  func stopRecording() throws -> any Promise<Void> {
    let recorder = self.recorder
    self.recorder = nil
    return .async { recorder?.stop() }
  }

  func sampleRecording() throws -> VoiceRecordingSample? {
    guard let recorder, recorder.isRecording else { return nil }
    recorder.updateMeters()
    return VoiceRecordingSample(
      durationMillis: recorder.currentTime * 1000,
      metering: Double(recorder.averagePower(forChannel: 0)))
  }

  func releaseRecording() throws -> any Promise<Void> {
    self.sessionConfigured = false
    return .async {
      let session = AVAudioSession.sharedInstance()
      try? session.setPreferredInput(nil)
      try session.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  func deleteRecording(path: String) throws {
    try? FileManager.default.removeItem(atPath: path)
  }

  func readRecording(path: String) throws -> any Promise<ArrayBuffer> {
    return .async {
      let data = try Data(contentsOf: URL(fileURLWithPath: path), options: .mappedIfSafe)
      return try ArrayBuffer.copy(data: data)
    }
  }

  func decodeRecording(path: String) throws -> any Promise<ArrayBuffer> {
    return .async {
      let url = URL(fileURLWithPath: path)
      var opened: ExtAudioFileRef?
      try checkOSStatus(ExtAudioFileOpenURL(url as CFURL, &opened))
      guard let file = opened else { throw RuntimeError("Could not open recording file") }
      defer { ExtAudioFileDispose(file) }
      var format = AudioStreamBasicDescription(
        mSampleRate: 16_000, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
        mBytesPerPacket: 2, mFramesPerPacket: 1, mBytesPerFrame: 2,
        mChannelsPerFrame: 1, mBitsPerChannel: 16, mReserved: 0)
      let formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
      try checkOSStatus(
        ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat, formatSize, &format))
      var pcm = Data()
      var chunk = [Int16](repeating: 0, count: 8192)
      try chunk.withUnsafeMutableBytes { bytes in
        while true {
          var frames = UInt32(bytes.count / 2)
          var buffers = AudioBufferList(
            mNumberBuffers: 1,
            mBuffers: AudioBuffer(
              mNumberChannels: 1, mDataByteSize: UInt32(bytes.count), mData: bytes.baseAddress))
          try checkOSStatus(ExtAudioFileRead(file, &frames, &buffers))
          if frames == 0 { break }
          let count = Int(frames) * 2
          pcm.append(contentsOf: bytes.prefix(count))
        }
      }
      guard !pcm.isEmpty else { throw RuntimeError("Recording is empty") }
      return try ArrayBuffer.copy(data: pcm)
    }
  }

  func isAppleSpeechAvailable() throws -> Bool {
    if #available(iOS 26, *) { return AppleSpeechEngine.isAvailable }
    let status = SFSpeechRecognizer.authorizationStatus()
    if status == .denied || status == .restricted { return false }
    return SFSpeechRecognizer()?.isAvailable ?? false
  }

  func hasOnDeviceSpeech() throws -> any Promise<Bool> {
    let available = try isAppleSpeechAvailable()
    return .async { available }
  }

  func preferredLocales() throws -> [String] {
    Locale.preferredLanguages
  }

  func prepareAppleSpeech(locale: String) throws -> any Promise<String?> {
    return .async {
      if #available(iOS 26, *) {
        do {
          return try await AppleSpeechEngine.prepare(locale)
        } catch AppleSpeechEngine.Failure.unsupportedLocale {
          return nil
        }
      }
      let authorization = await withCheckedContinuation { continuation in
        SFSpeechRecognizer.requestAuthorization { status in
          continuation.resume(returning: status)
        }
      }
      guard authorization == .authorized else { return nil }
      let requested = Locale(identifier: locale)
      if let recognizer = SFSpeechRecognizer(locale: requested), recognizer.isAvailable {
        return requested.identifier
      }
      if let fallback = SFSpeechRecognizer(locale: Locale.current), fallback.isAvailable {
        return Locale.current.identifier
      }
      return nil
    }
  }

  func transcribeWithAppleSpeech(path: String, locale: String) throws -> any Promise<String> {
    return .async {
      if #available(iOS 26, *) {
        return try await AppleSpeechEngine.transcribe(locale, file: URL(fileURLWithPath: path))
      }
      guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale))
        ?? SFSpeechRecognizer(locale: Locale.current),
        recognizer.isAvailable
      else {
        throw RuntimeError("On-device speech recognition is unavailable")
      }
      let request = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
      request.shouldReportPartialResults = false
      if recognizer.supportsOnDeviceRecognition {
        request.requiresOnDeviceRecognition = true
      }
      let once = SpeechContinuationGuard()
      return try await withCheckedThrowingContinuation { continuation in
        let task = recognizer.recognitionTask(with: request) { result, error in
          if let error {
            if once.claim() { continuation.resume(throwing: error) }
            return
          }
          if let result, result.isFinal {
            if once.claim() { continuation.resume(returning: result.bestTranscription.formattedString) }
          }
        }
        if task.isCancelled && once.claim() {
          continuation.resume(throwing: RuntimeError("Speech recognition cancelled"))
        }
      }
    }
  }
}

private final class SpeechContinuationGuard: @unchecked Sendable {
  private let lock = NSLock()
  private var resumed = false

  func claim() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if resumed { return false }
    resumed = true
    return true
  }
}

private func checkOSStatus(_ status: OSStatus) throws {
  guard status == noErr else {
    throw RuntimeError("Audio decode failed with OSStatus \(status)")
  }
}
