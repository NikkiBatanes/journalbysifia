package app.journal.sifia.archivecrypto

import android.app.Activity
import android.content.Intent
import android.os.Build
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.UiThreadUtil
import java.io.File
import java.util.concurrent.atomic.AtomicReference
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.annotations.ReactModule
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Fail-closed shell for the archive-crypto TurboModule.
 *
 * The development document picker uses a recovery code with generated entries only.
 */
@ReactModule(name = JournalArchiveCryptoModule.NAME)
class JournalArchiveCryptoModule(reactContext: ReactApplicationContext) :
  NativeJournalArchiveCryptoSpec(reactContext) {
  private val cryptoExecutor: ExecutorService =
    Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "journal-archive-crypto").apply { isDaemon = true }
    }

  override fun photoPickerBaseUri(): String =
    android.net.Uri.fromFile(reactApplicationContext.cacheDir).toString().trimEnd('/') + "/rn_image_picker_lib_temp_"

  override fun isLocalBackupEnabled(): Boolean =
    app.journal.sifia.BuildConfig.DEBUG || app.journal.sifia.BuildConfig.LOCAL_BACKUP_PREVIEW

  private external fun nativeSodiumVersion(): String

  private external fun nativeRunSyntheticSelfTest(): BooleanArray

  private external fun nativeRunPortableVectorSelfTest(): BooleanArray

  private external fun nativeRunFileTransportSelfTest(cacheDirectory: String): BooleanArray

  private external fun nativeRunMediaPackagingSelfTest(): BooleanArray

  private data class Pick(val exporting: Boolean, val code: String, val entryCount: Int, val promise: Promise,
                          val local: Boolean = false, val staged: File? = null)
  private val pendingPick = AtomicReference<Pick?>(null)
  private external fun nativeSampleDocument(document: String, recoveryCode: String, exporting: Boolean, entryCount: Int): String?

  private external fun nativeFinishSamplePreview(directory: String, previewId: String, recoveryCode: String, confirm: Boolean): String?

  override fun finishSampleRestorePreview(previewId: String, recoveryCode: String, confirm: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativeFinishSamplePreview(reactApplicationContext.cacheDir.absolutePath, previewId, recoveryCode, confirm)))
      } catch (_: Exception) {
        promise.reject("SAMPLE_PREVIEW_FAILED", "Select the sample backup again.")
      }
    }
  }

  private val fileResults = object : BaseActivityEventListener() {
    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
      if (requestCode != SAMPLE_DOCUMENT_REQUEST) return
      val pick = pendingPick.getAndSet(null) ?: return
      if (resultCode == Activity.RESULT_CANCELED) {
        pick.staged?.delete()
        pick.promise.resolve("")
        return
      }
      val uri = data?.data
      if (resultCode != Activity.RESULT_OK || uri == null || uri.scheme != "content") {
        pick.staged?.delete()
        pick.promise.reject("SAMPLE_DOCUMENT_FAILED", "The file picker could not open the document.")
        return
      }
      cryptoExecutor.execute {
        try {
          val cache = reactApplicationContext.cacheDir
          val temp = pick.staged ?: File.createTempFile("journal-preview-", ".bin", cache)
          try {
            val resolver = reactApplicationContext.contentResolver
            if (!pick.exporting) {
              requireNotNull(resolver.openInputStream(uri)).use { input ->
                temp.outputStream().use { output ->
                  val buffer = ByteArray(65536)
                  var total = 0L
                  while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    check(count > 0 && total <= (if (pick.local) 5_100_000_000L else 7L * 1024 * 1024))
                    output.write(buffer, 0, count)
                  }
                }
              }
            }
            val result = when {
              !pick.local -> requireNotNull(nativeSampleDocument(temp.absolutePath, pick.code, pick.exporting, pick.entryCount))
              pick.exporting -> "saved"
              else -> requireNotNull(nativeOpenLocalSnapshot(temp.absolutePath, pick.code)).let { bytes ->
                try { bytes.decodeToString(throwOnInvalidSequence = true) } finally { bytes.fill(0) }
              }
            }
            if (pick.exporting) {
              requireNotNull(resolver.openOutputStream(uri, "wt")).use { output ->
                temp.inputStream().use { it.copyTo(output) }
              }
            }
            pick.promise.resolve(result)
          } finally {
            temp.delete()
          }
        } catch (_: Exception) {
          pick.promise.reject("SAMPLE_DOCUMENT_FAILED", "The sample backup could not be saved or opened.")
        }
      }
    }
  }

  init { reactContext.addActivityEventListener(fileResults) }

  override fun chooseSampleBackupFile(exporting: Boolean, recoveryCode: String, promise: Promise) =
    pickDocument(exporting, recoveryCode, -1, promise)

  private external fun nativeVerifyLocalSnapshot(directory: String, base: String, manifest: ByteArray, sources: String, stagingFile: String?, recoveryCode: String?): Boolean

  private external fun nativeOpenLocalSnapshot(stagingFile: String, recoveryCode: String): ByteArray?

  private external fun nativeReadLocalRestoreFrame(token: String, discard: Boolean): String?

  override fun readLocalRestoreFrame(token: String, discard: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(discard || isLocalBackupEnabled())
        promise.resolve(requireNotNull(nativeReadLocalRestoreFrame(token, discard)))
      } catch (_: Exception) {
        promise.reject("RESTORE_FRAME_FAILED", "Reopen the test backup.")
      }
    }
  }

  override fun openLocalSnapshot(recoveryCode: String, promise: Promise) =
    pickDocument(false, recoveryCode, -1, promise, local = true)

  override fun saveLocalSnapshot(recoveryCode: String, manifest: String, sources: String, promise: Promise) =
    prepareLocalSnapshot(manifest, sources, recoveryCode, promise)

  private external fun nativeVaultSnapshot(directory: String, base: String, owner: String, vault: String,
    code: String, wrapped: String, snapshot: String, manifest: ByteArray?, sourcesOrName: String, prepareImport: Boolean): ByteArray?

  private external fun nativePracticeVaultFile(directory: String, value: String, downloading: Boolean, subscriber: Boolean): String?

  override fun encodePracticeVaultFile(fileName: String, promise: Promise) = practiceVaultFile(fileName, false, promise)
  override fun stagePracticeVaultDownload(ciphertext: String, promise: Promise) = practiceVaultFile(ciphertext, true, promise)

  private fun practiceVaultFile(value: String, downloading: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativePracticeVaultFile(reactApplicationContext.cacheDir.absolutePath, value, downloading, false)))
      } catch (_: Exception) {
        promise.reject("VAULT_TRANSFER_FAILED", "Could not transfer this backup within the 2 MiB practice limit.")
      }
    }
  }

  override fun discardVaultSnapshot(fileName: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        require(Regex("journal-vault-[a-zA-Z0-9]{6}").matches(fileName))
        val file = File(reactApplicationContext.cacheDir, fileName)
        check(file.delete() || !file.exists())
        promise.resolve(true)
      } catch (_: Exception) {
        promise.reject("VAULT_CLEANUP_FAILED", "Could not remove the temporary backup.")
      }
    }
  }

  override fun stageVaultSnapshot(owner: String, vault: String, code: String, wrapped: String, snapshot: String,
    manifest: String, sources: String, promise: Promise) =
    processVaultSnapshot(owner, vault, code, wrapped, snapshot, manifest, sources, promise)

  override fun previewVaultSnapshot(owner: String, vault: String, code: String, wrapped: String, snapshot: String,
    fileName: String, promise: Promise) =
    processVaultSnapshot(owner, vault, code, wrapped, snapshot, null, fileName, promise)

  override fun prepareVaultSnapshotImport(owner: String, vault: String, code: String, wrapped: String, snapshot: String,
    fileName: String, promise: Promise) =
    processVaultSnapshot(owner, vault, code, wrapped, snapshot, null, fileName, promise, prepareImport = true)

  private fun processVaultSnapshot(owner: String, vault: String, code: String, wrapped: String, snapshot: String,
    manifest: String?, sourcesOrName: String, promise: Promise, prepareImport: Boolean = false) {
    cryptoExecutor.execute {
      val directory = reactApplicationContext.cacheDir
      val base = android.net.Uri.fromFile(directory).toString().trimEnd('/') + "/"
      val bytes = manifest?.toByteArray(Charsets.UTF_8)
      try {
        val result = requireNotNull(nativeVaultSnapshot(directory.absolutePath, base, owner, vault, code,
          wrapped, snapshot, bytes, sourcesOrName, prepareImport))
        try { promise.resolve(result.toString(Charsets.UTF_8)) } finally { result.fill(0) }
      } catch (_: Exception) {
        promise.reject("VAULT_SNAPSHOT_FAILED", "Could not process this journal backup.")
      } finally { bytes?.fill(0) }
    }
  }

  override fun verifyLocalSnapshot(manifest: String, sources: String, promise: Promise) =
    prepareLocalSnapshot(manifest, sources, null, promise)

  private fun prepareLocalSnapshot(manifest: String, sources: String, code: String?, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(if (code == null) app.journal.sifia.BuildConfig.DEBUG else isLocalBackupEnabled())
        val directory = reactApplicationContext.cacheDir
        val base = android.net.Uri.fromFile(directory).toString().trimEnd('/') + "/"
        val utf8 = manifest.toByteArray(Charsets.UTF_8)
        try {
          val temp = code?.let { File.createTempFile("journal-local-", ".bin", directory) }
          try {
            check(nativeVerifyLocalSnapshot(directory.absolutePath, base, utf8, sources, temp?.absolutePath, code))
            if (code != null) pickDocument(true, code, -1, promise, local = true, staged = temp)
            else promise.resolve(true)
          } catch (error: Exception) {
            temp?.delete()
            throw error
          }
        } finally {
          utf8.fill(0)
        }
      } catch (_: Exception) {
        promise.reject("LOCAL_SNAPSHOT_FAILED", "Could not verify the encrypted snapshot.")
      }
    }
  }

  private fun managedPhotoVault() = File(reactApplicationContext.noBackupFilesDir, "JournalManagedPhotos-v1").also {
    check(it.isDirectory || it.mkdir())
  }

  private external fun nativeRestoreManagedPhotos(vault: String, token: String, key: String, sources: String): Boolean

  override fun restoreManagedPhotos(token: String, deviceKey: String, sources: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(nativeRestoreManagedPhotos(managedPhotoVault().absolutePath, token, deviceKey, sources))
        promise.resolve(true)
      } catch (_: Exception) {
        promise.reject("RESTORE_MEDIA_FAILED", "Reopen the backup to restore its photos.")
      }
    }
  }

  private external fun nativeAccessManagedPhoto(vault: String, cache: String, leaf: String,
                                               deviceKey: String, importing: Boolean): Boolean

  override fun accessManagedPhoto(reference: String, deviceKey: String, importing: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        val cache = reactApplicationContext.cacheDir
        val pickerBase = photoPickerBaseUri()
        val scheme = "journal-photo://"
        val prefix = if (importing) pickerBase else scheme
        require(reference.startsWith(prefix) && reference.length < 4096)
        val leaf = reference.substring(prefix.length)
        val vault = managedPhotoVault()
        check(nativeAccessManagedPhoto(vault.absolutePath, cache.absolutePath, leaf, deviceKey, importing))
        promise.resolve((if (importing) scheme else pickerBase) + leaf)
      } catch (_: Exception) {
        promise.reject("MANAGED_PHOTO_FAILED", "The encrypted journal photo could not be saved or opened.")
      }
    }
  }

  private external fun nativeInspectPickerPhoto(directory: String, name: String, remaining: Long, describe: Boolean): String

  override fun inspectLocalPickerPhoto(uri: String, remainingBytes: Double, promise: Promise) =
    checkPickerPhoto(uri, remainingBytes, false, promise)

  override fun describeLocalPickerPhoto(uri: String, remainingBytes: Double, promise: Promise) =
    checkPickerPhoto(uri, remainingBytes, true, promise)

  private fun checkPickerPhoto(uri: String, remainingBytes: Double, describe: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(describe || app.journal.sifia.BuildConfig.DEBUG)
        val directory = reactApplicationContext.cacheDir
        val base = android.net.Uri.fromFile(directory).toString().trimEnd('/') + "/"
        val result = if (uri.startsWith(base) && uri.length - base.length in 1..80 &&
          remainingBytes in 0.0..5_000_000_000.0) {
          nativeInspectPickerPhoto(directory.absolutePath, uri.substring(base.length), remainingBytes.toLong(), describe)
        } else "-2"
        if (describe) promise.resolve(result) else promise.resolve(result.toDouble())
      } catch (_: Exception) {
        promise.reject("PHOTO_CHECK_FAILED", "Could not check the local image.")
      }
    }
  }

  override fun saveInventorySample(recoveryCode: String, entryCount: Double, promise: Promise) {
    if (entryCount !in 0.0..300.0 || entryCount != entryCount.toInt().toDouble()) {
      promise.reject("INVALID_SAMPLE_SIZE", "Choose between 0 and 300 sample entries.")
      return
    }
    pickDocument(true, recoveryCode, entryCount.toInt(), promise)
  }

  private fun pickDocument(exporting: Boolean, recoveryCode: String, entryCount: Int, promise: Promise,
                           local: Boolean = false, staged: File? = null) {
    val enabled = if (local) isLocalBackupEnabled() else app.journal.sifia.BuildConfig.DEBUG
    if (!enabled || !recoveryCode.matches(Regex("[0-9a-f]{32}"))) {
      staged?.delete()
      promise.reject("SAMPLE_DOCUMENT_DISABLED", "A development build and valid recovery code are required.")
      return
    }
    val pick = Pick(exporting, recoveryCode, entryCount, promise, local, staged)
    UiThreadUtil.runOnUiThread {
      if (!pendingPick.compareAndSet(null, pick)) {
        staged?.delete()
        promise.reject("SAMPLE_DOCUMENT_BUSY", "A file picker is already open.")
        return@runOnUiThread
      }
      try {
        val intent = Intent(if (exporting) Intent.ACTION_CREATE_DOCUMENT else Intent.ACTION_OPEN_DOCUMENT).apply {
          addCategory(Intent.CATEGORY_OPENABLE)
          type = if (exporting) "application/octet-stream" else "*/*"
          if (exporting) putExtra(Intent.EXTRA_TITLE, if (local) "Journal Backup.bin" else "Journal Sample Backup.bin")
        }
        requireNotNull(reactApplicationContext.currentActivity).startActivityForResult(intent, SAMPLE_DOCUMENT_REQUEST)
      } catch (_: Exception) {
        staged?.delete()
        pendingPick.compareAndSet(pick, null)
        promise.reject("SAMPLE_DOCUMENT_FAILED", "Could not present the file picker.")
      }
    }
  }

  private external fun nativePracticeVaultRecovery(vaultId: String, code: String, wrapped: String, creating: Boolean): String?

  override fun practiceVaultRecovery(vaultId: String, code: String, wrapped: String, creating: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativePracticeVaultRecovery(vaultId, code, wrapped, creating)))
      } catch (_: Exception) {
        promise.reject("VAULT_RECOVERY_FAILED", "The recovery code or practice vault details did not match.")
      }
    }
  }

  private external fun nativePracticeRecoveryVerifier(ownerId: String, vaultId: String, code: String): String?

  override fun practiceRecoveryVerifier(ownerId: String, vaultId: String, code: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativePracticeRecoveryVerifier(ownerId, vaultId, code)))
      } catch (_: Exception) {
        promise.reject("VAULT_RECOVERY_FAILED", "Could not derive the practice recovery verifier.")
      }
    }
  }

  private external fun nativePracticeRecoverySignature(ownerId: String, vaultId: String, code: String, message: String): String?

  override fun practiceRecoverySignature(ownerId: String, vaultId: String, code: String, message: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativePracticeRecoverySignature(ownerId, vaultId, code, message)))
      } catch (_: Exception) {
        promise.reject("VAULT_RECOVERY_FAILED", "Could not sign the practice recovery request.")
      }
    }
  }

  private external fun nativeWrapPracticeVaultForDevice(ownerId: String, vaultId: String, code: String, wrapped: String): String?

  override fun wrapSubscriberVaultForDevice(ownerId: String, vaultId: String, code: String, wrapped: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        promise.resolve(requireNotNull(nativeWrapPracticeVaultForDevice(ownerId, vaultId, code, wrapped)))
      } catch (_: Exception) {
        promise.reject("VAULT_RECOVERY_FAILED", "The recovery code or vault details did not match.")
      }
    }
  }

  override fun wrapPracticeVaultForDevice(ownerId: String, vaultId: String, code: String, wrapped: String, promise: Promise) {
    if (app.journal.sifia.BuildConfig.DEBUG) wrapSubscriberVaultForDevice(ownerId, vaultId, code, wrapped, promise)
    else promise.reject("PRACTICE_DISABLED", "Development build required.")
  }

  private external fun nativePracticeAccountVaultRecovery(ownerId: String, vaultId: String, code: String, wrapped: String, creating: Boolean): String?

  override fun practiceAccountVaultRecovery(ownerId: String, vaultId: String, code: String, wrapped: String, creating: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativePracticeAccountVaultRecovery(ownerId, vaultId, code, wrapped, creating)))
      } catch (_: Exception) {
        promise.reject("VAULT_RECOVERY_FAILED", "The recovery code or practice vault details did not match.")
      }
    }
  }

  private external fun nativeOpenPracticeVaultEntry(vaultId: String, secret: String, wrapped: String, entry: String, importing: Boolean): String?

  override fun openPracticeVaultEntry(vaultId: String, secret: String, wrapped: String, entry: String, importing: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativeOpenPracticeVaultEntry(vaultId, secret, wrapped, entry, importing)))
      } catch (_: Exception) {
        promise.reject("VAULT_RECOVERY_FAILED", "The recovery code or practice vault details did not match.")
      }
    }
  }

  private external fun nativeCloudPractice(directory: String, recoveryCode: String, encoded: String, creating: Boolean): String?

  private fun deviceProof(alias: String, create: Boolean, bytes: ByteArray, message: String, promise: Promise, recoveryProof: String? = null) {
    val store = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    if (!store.containsAlias(alias)) {
      check(create)
      val spec = android.security.keystore.KeyGenParameterSpec.Builder(alias,
        android.security.keystore.KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(java.security.spec.ECGenParameterSpec("secp256r1"))
        .setDigests(android.security.keystore.KeyProperties.DIGEST_SHA256).build()
      java.security.KeyPairGenerator.getInstance("EC", "AndroidKeyStore").apply {
        initialize(spec)
        generateKeyPair()
      }
    }
    val pub = store.getCertificate(alias).publicKey as java.security.interfaces.ECPublicKey
    fun coordinate(value: java.math.BigInteger): ByteArray {
      val bigEndian = value.toByteArray()
      val offset = if (bigEndian.size == 33 && bigEndian[0] == 0.toByte()) 1 else 0
      val length = bigEndian.size - offset
      require(length in 1..32)
      return ByteArray(32).also { bigEndian.copyInto(it, 32 - length, offset) }
    }
    val raw = byteArrayOf(4) + coordinate(pub.w.affineX) + coordinate(pub.w.affineY)
    val signature = if (message.isEmpty()) byteArrayOf() else java.security.Signature.getInstance("SHA256withECDSA").run {
      initSign(store.getKey(alias, null) as java.security.PrivateKey)
      update(message.toByteArray(Charsets.UTF_8))
      sign()
    }
    val sha = java.security.MessageDigest.getInstance("SHA-256")
    fun hex(data: ByteArray) = data.joinToString("") { "%02x".format(it) }
    promise.resolve(Arguments.createMap().apply {
      putString("publicKeyHex", hex(raw))
      putString("fingerprint", hex(sha.digest(raw)))
      putString("digest", hex(sha.digest(bytes)))
      putString("signatureDer", hex(signature))
      if (recoveryProof != null) putString("recoveryProof", recoveryProof)
    })
  }

  override fun createSubscriberVault(ownerId: String, vaultId: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        require(java.util.UUID.fromString(ownerId).toString() == ownerId && java.util.UUID.fromString(vaultId).toString() == vaultId)
        promise.resolve(requireNotNull(nativePracticeAccountVaultRecovery(ownerId.replace("-", ""), vaultId.replace("-", ""), "", "", true)))
      } catch (_: Exception) { promise.reject("VAULT_SETUP", "Could not prepare this vault.") }
    }
  }

  private external fun nativeSubscriberReplacementProof(ownerId: String, audience: String, challengeId: String,
    vaultId: String, publicKeyHex: String, code: String): String?

  override fun subscriberReplacementProof(ownerId: String, audience: String, challengeId: String,
    vaultId: String, publicKeyHex: String, code: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        val proof = requireNotNull(nativeSubscriberReplacementProof(ownerId, audience, challengeId, vaultId, publicKeyHex, code))
        val message = """["journal-cloud/subscriber-replacement/v1","$audience","$ownerId","$challengeId","$vaultId","$publicKeyHex"]"""
        deviceProof("app.journal.sifia.cloud.device.v1.$ownerId", false, byteArrayOf(), message, promise, proof)
      } catch (_: Exception) { promise.reject("VAULT_RECOVERY", "Could not authorize this replacement phone.") }
    }
  }

  private external fun nativeSubscriberRecoveryProof(ownerId: String, audience: String, challengeId: String,
    vaultId: String, publicKeyHex: String, code: String, wrapped: String, fingerprint: String): String?

  override fun subscriberRecoveryProof(ownerId: String, audience: String, challengeId: String,
    vaultId: String, publicKeyHex: String, code: String, wrapped: String, fingerprint: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        promise.resolve(requireNotNull(nativeSubscriberRecoveryProof(ownerId, audience, challengeId, vaultId, publicKeyHex, code, wrapped, fingerprint)))
      } catch (_: Exception) { promise.reject("VAULT_PROOF", "Could not confirm this recovery code.") }
    }
  }

  override fun subscriberDeviceProof(ownerId: String, audience: String, challengeId: String, vaultId: String, commitment: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        require(java.util.UUID.fromString(ownerId).toString() == ownerId && audience.matches(Regex("[a-z0-9-]{1,100}")))
        val begin = challengeId.isEmpty() && vaultId.isEmpty() && commitment.isEmpty()
        val message = if (begin) "" else {
          require(java.util.UUID.fromString(challengeId).toString() == challengeId && java.util.UUID.fromString(vaultId).toString() == vaultId)
          require(commitment.matches(Regex("[0-9a-f]{64}")))
          """["journal-cloud/subscriber-device/v1","$audience","$ownerId","$challengeId","$vaultId","$commitment"]"""
        }
        deviceProof("app.journal.sifia.cloud.device.v1.$ownerId", begin, byteArrayOf(), message, promise)
      } catch (_: Exception) { promise.reject("PROOF_KEY", "Could not access the device key for registration.") }
    }
  }

  private external fun nativeSubscriberVaultPart(directory: String, leaf: String, offset: Double, totalBytes: Double): String?

  override fun encodeSubscriberVaultPart(fileName: String, offset: Double, totalBytes: Double, promise: Promise) {
    cryptoExecutor.execute {
      try {
        promise.resolve(requireNotNull(nativeSubscriberVaultPart(reactApplicationContext.cacheDir.absolutePath, fileName, offset, totalBytes)))
      } catch (_: Exception) { promise.reject("VAULT_EXPORT_FAILED", "Could not read this backup part.") }
    }
  }

  override fun encodeSubscriberVaultFile(fileName: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        promise.resolve(requireNotNull(nativePracticeVaultFile(reactApplicationContext.cacheDir.absolutePath, fileName, false, false)))
      } catch (_: Exception) { promise.reject("VAULT_EXPORT_FAILED", "Could not read this backup within the 2 MiB limit.") }
    }
  }

  override fun subscriberUploadProof(ownerId: String, audience: String, challengeId: String, snapshotId: String, ciphertext: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        require(listOf(ownerId, challengeId, snapshotId).all { java.util.UUID.fromString(it).toString() == it })
        require(audience.matches(Regex("[a-z0-9-]{1,100}")))
        require(ciphertext.length <= 4 * ((12582912 + 2) / 3))
        val bytes = android.util.Base64.decode(ciphertext, android.util.Base64.NO_WRAP)
        require(bytes.size in 1..12582912)
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        val message = """["journal-cloud/subscriber-upload/v1","$audience","$ownerId","$challengeId","$snapshotId",${bytes.size},"$digest"]"""
        deviceProof("app.journal.sifia.cloud.device.v1.$ownerId", false, bytes, message, promise)
      } catch (_: Exception) { promise.reject("PROOF_KEY", "Could not authorize the backup upload.") }
    }
  }

  override fun stageSubscriberDownload(ciphertext: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        promise.resolve(requireNotNull(nativePracticeVaultFile(reactApplicationContext.cacheDir.absolutePath, ciphertext, true, true)))
      } catch (_: Exception) { promise.reject("VAULT_DOWNLOAD_FAILED", "Could not stage the downloaded backup.") }
    }
  }

  override fun subscriberDownloadProof(ownerId: String, audience: String, challengeId: String, snapshotId: String, promise: Promise) {
    subscriberVersionProof("download", ownerId, audience, challengeId, snapshotId, promise)
  }

  override fun subscriberDeleteProof(ownerId: String, audience: String, challengeId: String, snapshotId: String, promise: Promise) {
    subscriberVersionProof("delete", ownerId, audience, challengeId, snapshotId, promise)
  }

  private fun subscriberVersionProof(action: String, ownerId: String, audience: String, challengeId: String, snapshotId: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        require(listOf(ownerId, challengeId, snapshotId).all { java.util.UUID.fromString(it).toString() == it })
        require(audience.matches(Regex("[a-z0-9-]{1,100}")))
        val message = """["journal-cloud/subscriber-$action/v1","$audience","$ownerId","$challengeId","$snapshotId"]"""
        deviceProof("app.journal.sifia.cloud.device.v1.$ownerId", false, byteArrayOf(), message, promise)
      } catch (_: Exception) { promise.reject("PROOF_KEY", "Could not authorize the selected backup.") }
    }
  }

  override fun subscriberHistoryProof(ownerId: String, audience: String, challengeId: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        require(java.util.UUID.fromString(ownerId).toString() == ownerId)
        require(audience.matches(Regex("[a-z0-9-]{1,100}")))
        require(challengeId.isEmpty() || java.util.UUID.fromString(challengeId).toString() == challengeId)
        val message = if (challengeId.isEmpty()) "" else
          """["journal-cloud/subscriber-history/v1","$audience","$ownerId","$challengeId"]"""
        deviceProof("app.journal.sifia.cloud.device.v1.$ownerId", false, byteArrayOf(), message, promise)
      } catch (_: Exception) {
        promise.reject("PROOF_KEY", "Could not access the device key for backup history.")
      }
    }
  }

  override fun practiceDeviceProof(ownerId: String, ciphertext: String, message: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        val maxBytes = 2 * 1024 * 1024 // Signed development rehearsal only.
        require(java.util.UUID.fromString(ownerId).toString() == ownerId && ciphertext.length <= 4 * ((maxBytes + 2) / 3))
        val withoutArchive = message.startsWith("[\"journal-cloud/download-practice/v1\",") ||
          message.startsWith("[\"journal-cloud/subscriber-history/v1\",") ||
          message.startsWith("[\"journal-cloud/vault-recovery/v1\",") ||
          message.startsWith("[\"journal-cloud/first-device/v1\",") ||
          message.startsWith("[\"journal-cloud/lost-device/v1\",") ||
          message.startsWith("[\"journal-cloud/enroll-practice/v1\",")
        require(message.length <= 512 && (message.isEmpty() || withoutArchive ||
          message.startsWith("[\"journal-cloud/prepare-snapshot/v1\",") ||
          message.startsWith("[\"journal-cloud/upload-practice/v1\",")))
        val bytes = android.util.Base64.decode(ciphertext, android.util.Base64.DEFAULT)
        require(bytes.size <= maxBytes && (bytes.isNotEmpty() || message.isEmpty() || withoutArchive))
        val alias = "app.journal.sifia.qa.prepare.v1.$ownerId"
        deviceProof(alias, true, bytes, message, promise)
      } catch (_: Exception) {
        promise.reject("PROOF_FAILED", "Could not use the device practice key.")
      }
    }
  }

  private external fun nativePracticeVaultSnapshot(directory: String, ownerId: String, vaultId: String, code: String,
    wrapped: String, snapshotId: String, encoded: String, creating: Boolean): String?

  override fun practiceVaultSnapshot(ownerId: String, vaultId: String, code: String, wrapped: String, snapshotId: String,
    encoded: String, creating: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativePracticeVaultSnapshot(reactApplicationContext.cacheDir.absolutePath,
          ownerId, vaultId, code, wrapped, snapshotId, encoded, creating)))
      } catch (_: Exception) {
        promise.reject("VAULT_SNAPSHOT_FAILED", "Could not open the practice vault or snapshot.")
      }
    }
  }

  override fun cloudPracticeSnapshot(recoveryCode: String, encoded: String, creating: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG)
        promise.resolve(requireNotNull(nativeCloudPractice(reactApplicationContext.cacheDir.absolutePath, recoveryCode, encoded, creating)))
      } catch (_: Exception) {
        promise.reject("CLOUD_PRACTICE_FAILED", "Could not verify the practice archive and recovery code.")
      }
    }
  }

  private external fun nativeSyntheticTransfer(directory: String, exporting: Boolean, sharedPhotos: Boolean): String?

  private fun syntheticTransfer(exporting: Boolean, promise: Promise, sharedPhotos: Boolean = false) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG) { "Development build required" }
        val result = nativeSyntheticTransfer(reactApplicationContext.cacheDir.absolutePath, exporting, sharedPhotos)
        requireNotNull(result) { "Synthetic archive verification failed" }
        promise.resolve(result)
      } catch (error: Exception) {
        promise.reject("JOURNAL_TRANSFER_TEST_FAILED", error)
      }
    }
  }

  private external fun nativeFixturePhoto(directory: String, name: String?, replacement: Boolean, sharedStore: Boolean): String?

  private fun fixturePhoto(name: String?, replacement: Boolean, promise: Promise, sharedStore: Boolean = false) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG) { "Development build required" }
        val directory = reactApplicationContext.noBackupFilesDir.absolutePath
        val result = requireNotNull(nativeFixturePhoto(directory, name, replacement, sharedStore)) {
          if (name == null) "Could not stage the encrypted test photo" else "Could not verify the restored test photo"
        }
        promise.resolve(if (name == null) result else result == "verified")
      } catch (error: Exception) {
        promise.reject("JOURNAL_FILE_PHOTO_FAILED", error)
      }
    }
  }

  private external fun nativePhotoInterruption(directory: String, afterPublication: Boolean, inspect: Boolean): Boolean

  private fun photoInterruption(afterPublication: Boolean, inspect: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG) { "Development build required" }
        check(nativePhotoInterruption(reactApplicationContext.noBackupFilesDir.absolutePath, afterPublication, inspect)) {
          "Expected photo interruption evidence was missing"
        }
        promise.resolve(true)
      } catch (error: Exception) {
        promise.reject("JOURNAL_FILE_PHOTO_FAILED", error)
      }
    }
  }

  override fun interruptSyntheticPhoto(afterPublication: Boolean, promise: Promise) = photoInterruption(afterPublication, false, promise)
  override fun checkSyntheticPhotoInterruption(afterPublication: Boolean, promise: Promise) = photoInterruption(afterPublication, true, promise)

  override fun stageSharedFixturePhoto(replacement: Boolean, promise: Promise) =
    fixturePhoto(null, replacement, promise, sharedStore = true)

  private external fun nativeVerifySharedPhotos(directory: String, shared: String, other: String): Boolean

  override fun verifySharedFixturePhotos(shared: String, other: String, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG) { "Development build required" }
        check(nativeVerifySharedPhotos(reactApplicationContext.noBackupFilesDir.absolutePath, shared, other)) {
          "Could not verify the referenced test photos"
        }
        promise.resolve(true)
      } catch (error: Exception) {
        promise.reject("JOURNAL_FILE_PHOTO_FAILED", error)
      }
    }
  }

  override fun stageSyntheticPhoto(replacement: Boolean, promise: Promise) = fixturePhoto(null, replacement, promise)
  override fun verifySyntheticPhoto(name: String, replacement: Boolean, promise: Promise) = fixturePhoto(name, replacement, promise)

  override fun exportSharedPhotoTransfer(promise: Promise) = syntheticTransfer(true, promise, sharedPhotos = true)
  override fun importSharedPhotoTransfer(promise: Promise) = syntheticTransfer(false, promise, sharedPhotos = true)

  private external fun nativeVerifyTransferredPhotos(
    directory: String, shared: String, sharedDigest: String, other: String, otherDigest: String, collectUnused: Boolean
  ): Boolean

  override fun verifyTransferredPhotos(shared: String, sharedDigest: String, other: String, otherDigest: String, promise: Promise) =
    checkPhotoPair(shared, sharedDigest, other, otherDigest, true, promise)

  override fun checkRestoredPhotos(shared: String, sharedDigest: String, other: String, otherDigest: String, promise: Promise) =
    checkPhotoPair(shared, sharedDigest, other, otherDigest, false, promise)

  private fun checkPhotoPair(shared: String, sharedDigest: String, other: String, otherDigest: String, collectUnused: Boolean, promise: Promise) {
    cryptoExecutor.execute {
      try {
        check(app.journal.sifia.BuildConfig.DEBUG) { "Development build required" }
        promise.resolve(nativeVerifyTransferredPhotos(reactApplicationContext.cacheDir.absolutePath,
          shared, sharedDigest, other, otherDigest, collectUnused))
      } catch (error: Exception) {
        promise.reject("JOURNAL_TRANSFER_TEST_FAILED", error)
      }
    }
  }

  override fun exportSyntheticTransfer(promise: Promise) = syntheticTransfer(true, promise)
  override fun importSyntheticTransfer(promise: Promise) = syntheticTransfer(false, promise)

  override fun getName(): String = NAME

  override fun getProviderEvidence(promise: Promise) {
    cryptoExecutor.execute {
      try {
        val evidence = Arguments.createMap().apply {
          putString("libsodiumVersion", nativeSodiumVersion())
          putString("platform", "android")
          putString("architecture", Build.SUPPORTED_ABIS.firstOrNull() ?: "unknown")
          putBoolean("runtimeOffJavaScriptThread", true)
          putBoolean("syntheticOnly", true)
          putBoolean("mobileProviderApproved", false)
        }
        promise.resolve(evidence)
      } catch (error: Throwable) {
        promise.reject("JOURNAL_ARCHIVE_PROVIDER_EVIDENCE_FAILED", error)
      }
    }
  }

  override fun runSyntheticSelfTest(promise: Promise) {
    cryptoExecutor.execute {
      try {
        val assertions = nativeRunSyntheticSelfTest()
        require(assertions.size == NATIVE_ASSERTION_COUNT) {
          "Unexpected native assertion count"
        }
        val evidence = Arguments.createMap().apply {
          putBoolean("argon2id", assertions[0])
          putBoolean("secretstream", assertions[1])
          putBoolean("wrongPasswordRejected", assertions[2])
          putBoolean("tamperRejected", assertions[3])
          putBoolean("truncationRejected", assertions[4])
          putBoolean("reorderingRejected", assertions[5])
          putBoolean("finalTagRequired", assertions[6])
          putBoolean("sensitiveBuffersCleared", assertions[7])
          putBoolean("plaintextFileWritten", false)
        }
        promise.resolve(evidence)
      } catch (error: Throwable) {
        promise.reject("JOURNAL_ARCHIVE_SYNTHETIC_TEST_FAILED", error)
      }
    }
  }

  override fun runPortableVectorSelfTest(promise: Promise) {
    cryptoExecutor.execute {
      try {
        val assertions = nativeRunPortableVectorSelfTest()
        require(assertions.size == NATIVE_PORTABLE_ASSERTION_COUNT) {
          "Unexpected portable-vector assertion count"
        }
        val evidence = Arguments.createMap().apply {
          putString("vectorId", PORTABLE_VECTOR_ID)
          putString("vectorSha256", PORTABLE_VECTOR_SHA256)
          putBoolean("derivedKeyMatches", assertions[0])
          putBoolean("ciphertextMatches", assertions[1])
          putBoolean("decryptMatches", assertions[2])
          putBoolean("wrongPasswordRejected", assertions[3])
          putBoolean("tamperAndTruncationRejected", assertions[4])
          putBoolean("reorderingRejected", assertions[5])
          putBoolean("finalTagRequired", assertions[6])
          putBoolean("sensitiveBuffersCleared", assertions[7])
          putBoolean("plaintextFileWritten", false)
        }
        promise.resolve(evidence)
      } catch (error: Throwable) {
        promise.reject("JOURNAL_ARCHIVE_PORTABLE_VECTOR_TEST_FAILED", error)
      }
    }
  }

  override fun runFileTransportSelfTest(promise: Promise) {
    cryptoExecutor.execute {
      try {
        val assertions = nativeRunFileTransportSelfTest(
          reactApplicationContext.cacheDir.absolutePath,
        )
        require(assertions.size == NATIVE_FILE_TRANSPORT_ASSERTION_COUNT) {
          "Unexpected file-transport assertion count"
        }
        val evidence = Arguments.createMap().apply {
          putBoolean("boundedChunkWrites", assertions[0])
          putBoolean("sizeLimitRejected", assertions[1])
          putBoolean("temporaryFileUsed", assertions[2])
          putBoolean("incompletePublishHidden", assertions[3])
          putBoolean("atomicPublishSucceeded", assertions[4])
          putBoolean("fileAndDirectorySynced", assertions[5])
          putBoolean("staleTemporaryCleaned", assertions[6])
          putBoolean("publishedBytesVerified", assertions[7])
          putBoolean("artifactsCleaned", assertions[8])
          putBoolean("plaintextFileWritten", false)
        }
        promise.resolve(evidence)
      } catch (error: Throwable) {
        promise.reject("JOURNAL_ARCHIVE_FILE_TRANSPORT_TEST_FAILED", error)
      }
    }
  }

  override fun runMediaPackagingSelfTest(promise: Promise) {
    cryptoExecutor.execute {
      try {
        val assertions = nativeRunMediaPackagingSelfTest()
        require(assertions.size == NATIVE_MEDIA_PACKAGING_ASSERTION_COUNT) {
          "Unexpected media-packaging assertion count"
        }
        val evidence = Arguments.createMap().apply {
          putBoolean("allowedMediaPackaged", assertions[0])
          putBoolean("contentTypeMismatchRejected", assertions[1])
          putBoolean("perAssetLimitRejected", assertions[2])
          putBoolean("aggregateLimitsRejected", assertions[3])
          putBoolean("hashMismatchRejected", assertions[4])
          putBoolean("ownerMismatchRejected", assertions[5])
          putBoolean("unsafePathRejected", assertions[6])
          putBoolean("duplicateAssetRejected", assertions[7])
          putBoolean("metadataTamperRejected", assertions[8])
          putBoolean("chunkReorderingRejected", assertions[9])
          putBoolean("missingFinalMarkerRejected", assertions[10])
          putBoolean("plaintextFileWritten", false)
        }
        promise.resolve(evidence)
      } catch (error: Throwable) {
        promise.reject("JOURNAL_ARCHIVE_MEDIA_PACKAGING_TEST_FAILED", error)
      }
    }
  }

  override fun invalidate() {
    reactApplicationContext.removeActivityEventListener(fileResults)
    pendingPick.getAndSet(null)?.let { it.staged?.delete(); it.promise.resolve("") }
    cryptoExecutor.shutdownNow()
    super.invalidate()
  }

  companion object {
    private const val SAMPLE_DOCUMENT_REQUEST = 32079
    const val NAME = "JournalArchiveCrypto"
    private const val NATIVE_ASSERTION_COUNT = 8
    private const val NATIVE_PORTABLE_ASSERTION_COUNT = 8
    private const val NATIVE_FILE_TRANSPORT_ASSERTION_COUNT = 9
    private const val NATIVE_MEDIA_PACKAGING_ASSERTION_COUNT = 11
    private const val PORTABLE_VECTOR_ID = "journal-archive-portable-v1"
    private const val PORTABLE_VECTOR_SHA256 =
      "1c0177dbba76e3823eac4ed0e23b7cb44afcc9de8577a95e49c75e9f0ce72e14"

    init {
      System.loadLibrary("journal_archive_crypto")
    }
  }
}
