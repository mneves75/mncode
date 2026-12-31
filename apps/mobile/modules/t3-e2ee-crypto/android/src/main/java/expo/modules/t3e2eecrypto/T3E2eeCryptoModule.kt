package expo.modules.t3e2eecrypto

import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.zip.Deflater
import java.util.zip.Inflater
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class T3E2eeCryptoModule : Module() {
  private val random = SecureRandom()

  private val p256Spec: ECParameterSpec by lazy {
    AlgorithmParameters.getInstance("EC").run {
      init(ECGenParameterSpec("secp256r1"))
      getParameterSpec(ECParameterSpec::class.java)
    }
  }

  private fun decode(b64: String): ByteArray = Base64.decode(b64, Base64.NO_WRAP)

  private fun encode(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

  private fun fixed32(value: BigInteger): ByteArray {
    val raw = value.toByteArray()
    return when {
      raw.size == 32 -> raw
      raw.size > 32 -> raw.copyOfRange(raw.size - 32, raw.size)
      else -> ByteArray(32 - raw.size) + raw
    }
  }

  private fun toEcPrivateKey(raw: ByteArray): ECPrivateKey =
    KeyFactory
      .getInstance("EC")
      .generatePrivate(ECPrivateKeySpec(BigInteger(1, raw), p256Spec)) as ECPrivateKey

  @Suppress("LongMethod") // A flat list of the module's functions.
  override fun definition() = ModuleDefinition {
    Name("T3E2eeCrypto")

    Function("randomBytes") { length: Int ->
      ByteArray(maxOf(0, length)).also(random::nextBytes).let(::encode)
    }

    Function("sha256") { dataB64: String ->
      encode(MessageDigest.getInstance("SHA-256").digest(decode(dataB64)))
    }

    Function("generateP256KeyPair") {
      val gen = KeyPairGenerator.getInstance("EC")
      gen.initialize(ECGenParameterSpec("secp256r1"), random)
      val pair = gen.generateKeyPair()
      val priv = pair.private as ECPrivateKey
      val pub = pair.public as ECPublicKey
      val pubRaw = byteArrayOf(0x04) + fixed32(pub.w.affineX) + fixed32(pub.w.affineY)
      mapOf(
        "privateKey" to encode(fixed32(priv.s)),
        "publicKey" to encode(pubRaw),
      )
    }

    Function("p256Ecdh") { privateKeyB64: String, peerPublicB64: String ->
      val point = decode(peerPublicB64)
      require(point.size == 65 && point[0] == 0x04.toByte()) { "Invalid P-256 public key" }
      val pub = KeyFactory.getInstance("EC").generatePublic(
        ECPublicKeySpec(
          ECPoint(
            BigInteger(1, point.copyOfRange(1, 33)),
            BigInteger(1, point.copyOfRange(33, 65)),
          ),
          p256Spec,
        ),
      )
      val agreement = KeyAgreement.getInstance("ECDH")
      agreement.init(toEcPrivateKey(decode(privateKeyB64)))
      agreement.doPhase(pub, true)
      encode(agreement.generateSecret())
    }

    Function("hkdfSha256") { ikmB64: String, saltB64: String, infoB64: String, length: Int ->
      require(length in 1..(255 * 32)) { "Invalid HKDF length" }
      val salt = decode(saltB64).let { if (it.isEmpty()) ByteArray(32) else it }
      val extract = Mac.getInstance("HmacSHA256")
      extract.init(SecretKeySpec(salt, "HmacSHA256"))
      val prk = extract.doFinal(decode(ikmB64))
      val expand = Mac.getInstance("HmacSHA256")
      expand.init(SecretKeySpec(prk, "HmacSHA256"))
      val info = decode(infoB64)
      val out = ByteArray(length)
      var prev = ByteArray(0)
      var offset = 0
      var counter = 1
      while (offset < length) {
        expand.reset()
        expand.update(prev)
        expand.update(info)
        expand.update(counter.toByte())
        prev = expand.doFinal()
        val n = minOf(prev.size, length - offset)
        System.arraycopy(prev, 0, out, offset, n)
        offset += n
        counter += 1
      }
      encode(out)
    }

    Function("aes256GcmEncrypt") {
        keyB64: String,
        nonceB64: String,
        aadB64: String,
        plaintextB64: String
      ->
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(
        Cipher.ENCRYPT_MODE,
        SecretKeySpec(decode(keyB64), "AES"),
        GCMParameterSpec(128, decode(nonceB64))
      )
      cipher.updateAAD(decode(aadB64))
      encode(cipher.doFinal(decode(plaintextB64)))
    }

    Function("aes256GcmDecrypt") {
        keyB64: String,
        nonceB64: String,
        aadB64: String,
        ciphertextB64: String
      ->
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(
        Cipher.DECRYPT_MODE,
        SecretKeySpec(decode(keyB64), "AES"),
        GCMParameterSpec(128, decode(nonceB64))
      )
      cipher.updateAAD(decode(aadB64))
      encode(cipher.doFinal(decode(ciphertextB64)))
    }

    Function("verifyEd25519Spki") { spkiB64: String, sigB64: String, messageB64: String ->
      val pub =
        KeyFactory.getInstance("Ed25519").generatePublic(X509EncodedKeySpec(decode(spkiB64)))
      val verifier = Signature.getInstance("Ed25519")
      verifier.initVerify(pub)
      verifier.update(decode(messageB64))
      verifier.verify(decode(sigB64))
    }

    Function("deflateRaw") { dataB64: String ->
      val deflater = Deflater(Deflater.DEFAULT_COMPRESSION, true)
      try {
        deflater.setInput(decode(dataB64))
        deflater.finish()
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (!deflater.finished()) {
          val n = deflater.deflate(buf)
          if (n > 0) out.write(buf, 0, n)
        }
        encode(out.toByteArray())
      } finally {
        deflater.end()
      }
    }

    Function("inflateRaw") { dataB64: String, maxOutputBytes: Int ->
      val limit = maxOf(1, maxOutputBytes)
      val inflater = Inflater(true)
      try {
        inflater.setInput(decode(dataB64))
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (!inflater.finished()) {
          val n = inflater.inflate(buf)
          if (n > 0) {
            require(out.size() + n <= limit) { "Decompressed payload exceeds max limit" }
            out.write(buf, 0, n)
          } else if (inflater.needsInput() || inflater.needsDictionary()) {
            break
          }
        }
        encode(out.toByteArray())
      } finally {
        inflater.end()
      }
    }
  }
}
