import Compression
import CryptoKit
import ExpoModulesCore
import Foundation
import Security

private enum T3E2eeCryptoError: Error {
  case invalidKey
  case invalidInput(String)
  case compressionFailed
}

public final class T3E2eeCryptoModule: Module {
  private static let ed25519SpkiPrefix: [UInt8] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
  ]

  public func definition() -> ModuleDefinition {
    Name("T3E2eeCrypto")

    Function("randomBytes") { (length: Int) -> String in
      var data = Data(count: max(0, length))
      let status = data.withUnsafeMutableBytes { ptr in
        SecRandomCopyBytes(kSecRandomDefault, data.count, ptr.baseAddress!)
      }
      guard status == errSecSuccess else { throw T3E2eeCryptoError.invalidInput("randomBytes") }
      return data.base64EncodedString()
    }

    Function("sha256") { (dataB64: String) -> String in
      guard let data = Data(base64Encoded: dataB64) else {
        throw T3E2eeCryptoError.invalidInput("sha256")
      }
      return Data(SHA256.hash(data: data)).base64EncodedString()
    }

    Function("generateP256KeyPair") { () -> [String: String] in
      let key = P256.KeyAgreement.PrivateKey()
      return [
        "privateKey": key.rawRepresentation.base64EncodedString(),
        "publicKey": key.publicKey.x963Representation.base64EncodedString(),
      ]
    }

    Function("p256Ecdh") { (privateKeyB64: String, peerPublicB64: String) -> String in
      guard
        let privData = Data(base64Encoded: privateKeyB64),
        let peerData = Data(base64Encoded: peerPublicB64)
      else {
        throw T3E2eeCryptoError.invalidKey
      }
      let priv = try P256.KeyAgreement.PrivateKey(rawRepresentation: privData)
      let peer = try P256.KeyAgreement.PublicKey(x963Representation: peerData)
      let shared = try priv.sharedSecretFromKeyAgreement(with: peer)
      return shared.withUnsafeBytes { Data($0) }.base64EncodedString()
    }

    Function("hkdfSha256") { (ikmB64: String, saltB64: String, infoB64: String, length: Int) -> String in
      guard
        length > 0,
        length <= 255 * 32,
        let ikm = Data(base64Encoded: ikmB64),
        let salt = Data(base64Encoded: saltB64),
        let info = Data(base64Encoded: infoB64)
      else {
        throw T3E2eeCryptoError.invalidInput("hkdfSha256")
      }
      let derived = HKDF<SHA256>.deriveKey(
        inputKeyMaterial: SymmetricKey(data: ikm),
        salt: salt,
        info: info,
        outputByteCount: length
      )
      return derived.withUnsafeBytes { Data($0) }.base64EncodedString()
    }

    Function("aes256GcmEncrypt") { (keyB64: String, nonceB64: String, aadB64: String, plaintextB64: String) -> String in
      guard
        let key = Data(base64Encoded: keyB64),
        let nonce = Data(base64Encoded: nonceB64),
        let aad = Data(base64Encoded: aadB64),
        let plaintext = Data(base64Encoded: plaintextB64)
      else {
        throw T3E2eeCryptoError.invalidInput("aes256GcmEncrypt")
      }
      let sealed = try AES.GCM.seal(
        plaintext,
        using: SymmetricKey(data: key),
        nonce: try AES.GCM.Nonce(data: nonce),
        authenticating: aad
      )
      return (sealed.ciphertext + sealed.tag).base64EncodedString()
    }

    Function("aes256GcmDecrypt") { (keyB64: String, nonceB64: String, aadB64: String, ciphertextB64: String) -> String in
      guard
        let key = Data(base64Encoded: keyB64),
        let nonce = Data(base64Encoded: nonceB64),
        let aad = Data(base64Encoded: aadB64),
        let raw = Data(base64Encoded: ciphertextB64),
        raw.count >= 16
      else {
        throw T3E2eeCryptoError.invalidInput("aes256GcmDecrypt")
      }
      let box = try AES.GCM.SealedBox(
        nonce: try AES.GCM.Nonce(data: nonce),
        ciphertext: raw.prefix(raw.count - 16),
        tag: raw.suffix(16)
      )
      let plain = try AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: aad)
      return plain.base64EncodedString()
    }

    Function("verifyEd25519Spki") { (spkiB64: String, sigB64: String, messageB64: String) -> Bool in
      guard
        let spki = Data(base64Encoded: spkiB64),
        let sig = Data(base64Encoded: sigB64),
        let message = Data(base64Encoded: messageB64),
        spki.count == Self.ed25519SpkiPrefix.count + 32,
        Array(spki.prefix(Self.ed25519SpkiPrefix.count)) == Self.ed25519SpkiPrefix
      else {
        throw T3E2eeCryptoError.invalidKey
      }
      let pub = try Curve25519.Signing.PublicKey(rawRepresentation: Data(spki.suffix(32)))
      return pub.isValidSignature(sig, for: message)
    }

    Function("deflateRaw") { (dataB64: String) -> String in
      guard let input = Data(base64Encoded: dataB64) else {
        throw T3E2eeCryptoError.invalidInput("deflateRaw")
      }
      if input.isEmpty { return Data([0x03, 0x00]).base64EncodedString() }
      var capacity = max(64, input.count + 64)
      while true {
        var dst = Data(count: capacity)
        let written = input.withUnsafeBytes { srcPtr in
          dst.withUnsafeMutableBytes { dstPtr in
            compression_encode_buffer(
              dstPtr.bindMemory(to: UInt8.self).baseAddress!,
              capacity,
              srcPtr.bindMemory(to: UInt8.self).baseAddress!,
              input.count,
              nil,
              COMPRESSION_ZLIB
            )
          }
        }
        if written > 0 {
          dst.count = written
          return dst.base64EncodedString()
        }
        if capacity >= input.count * 2 + 65_536 {
          throw T3E2eeCryptoError.compressionFailed
        }
        capacity *= 2
      }
    }

    Function("inflateRaw") { (dataB64: String, maxOutputBytes: Int) -> String in
      guard let input = Data(base64Encoded: dataB64) else {
        throw T3E2eeCryptoError.invalidInput("inflateRaw")
      }
      let limit = max(1, maxOutputBytes)
      var stream = compression_stream(
        dst_ptr: UnsafeMutablePointer<UInt8>(bitPattern: 1)!,
        dst_size: 0,
        src_ptr: UnsafePointer<UInt8>(bitPattern: 1)!,
        src_size: 0,
        state: nil
      )
      guard compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else {
        throw T3E2eeCryptoError.compressionFailed
      }
      defer { compression_stream_destroy(&stream) }
      var output = Data()
      let chunkSize = min(65_536, max(1024, limit))
      var scratch = Data(count: chunkSize)
      try input.withUnsafeBytes { srcBuf in
        stream.src_ptr = srcBuf.bindMemory(to: UInt8.self).baseAddress ?? UnsafePointer<UInt8>(bitPattern: 1)!
        stream.src_size = input.count
        while true {
          let outStatus = scratch.withUnsafeMutableBytes { dstBuf -> compression_status in
            stream.dst_ptr = dstBuf.bindMemory(to: UInt8.self).baseAddress!
            stream.dst_size = chunkSize
            return compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
          }
          let produced = chunkSize - stream.dst_size
          if produced > 0 {
            if output.count + produced > limit { throw T3E2eeCryptoError.compressionFailed }
            output.append(scratch.prefix(produced))
          }
          if outStatus == COMPRESSION_STATUS_END { break }
          if outStatus != COMPRESSION_STATUS_OK { throw T3E2eeCryptoError.compressionFailed }
        }
      }
      return output.base64EncodedString()
    }
  }
}
