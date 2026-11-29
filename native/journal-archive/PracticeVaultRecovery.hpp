// Offline synthetic vault. Only the user recovery code and wrapped key cross the bridge.
#pragma once
#include "VaultKeyRecovery.hpp"
#include <stdexcept>
#include <string>

namespace journal_vault_recovery {
inline void requireRecovery(bool condition) {
  if (!condition) throw std::runtime_error("Practice vault recovery failed");
}

template <size_t N>
inline std::string encodeHex(const std::array<unsigned char, N> &bytes) {
  std::string out(2 * N + 1, '\0');
  sodium_bin2hex(out.data(), out.size(), bytes.data(), N);
  out.pop_back();
  return out;
}

template <size_t N>
inline void decodeHex(const std::string &value, std::array<unsigned char, N> &bytes) {
  requireRecovery(value.size() == 2 * N && sodium_hex2bin(bytes.data(), N, value.data(),
    value.size(), nullptr, nullptr, nullptr) == 0);
}

// A synthetic note with a fresh ID lets the restart check identify the exact entry.
constexpr char practiceNotePrefix[] = "Practice journal entry ";
constexpr size_t practiceNoteSize = sizeof(practiceNotePrefix) - 1 + 32;
using EncryptedNote = std::array<unsigned char, nonceSize + practiceNoteSize + crypto_secretbox_MACBYTES>;

inline void derivePracticeKey(const SecretKey &base, const char (&context)[9], SecretKey &key) {
  requireRecovery(crypto_kdf_derive_from_key(key.bytes.data(), key.bytes.size(), 1, context, base.bytes.data()) == 0);
}

// Public verifier for a random 256-bit recovery code. The owner, vault and
// envelope generation scope the key to this recovery identity.
inline std::string recoveryVerifierOrSignature(const std::string &ownerId,
    const std::string &vaultId, const std::string &code, const std::string &message) {
  requireRecovery(sodium_init() >= 0);
  VaultIdentity identity{{}, {}, 1};
  decodeHex(ownerId, identity.owner);
  decodeHex(vaultId, identity.vault);
  SecretKey recovery, domainKey, seed;
  decodeHex(code, recovery.bytes);
  derivePracticeKey(recovery, "JnlRcv01", domainKey);
  const auto scope = associatedData(identity);
  static_assert(crypto_sign_ed25519_SEEDBYTES == keySize);
  requireRecovery(crypto_generichash(seed.bytes.data(), seed.bytes.size(), scope.data(), scope.size(),
    domainKey.bytes.data(), domainKey.bytes.size()) == 0);
  std::array<unsigned char, crypto_sign_ed25519_PUBLICKEYBYTES> verifier{};
  std::array<unsigned char, crypto_sign_ed25519_SECRETKEYBYTES> signingKey{};
  const int status = crypto_sign_ed25519_seed_keypair(verifier.data(), signingKey.data(), seed.bytes.data());
  std::array<unsigned char, crypto_sign_ed25519_BYTES> signature{};
  const bool signedMessage = status == 0 && (message.empty() ||
    crypto_sign_ed25519_detached(signature.data(), nullptr,
      reinterpret_cast<const unsigned char *>(message.data()), message.size(), signingKey.data()) == 0);
  sodium_memzero(signingKey.data(), signingKey.size());
  requireRecovery(signedMessage);
  return message.empty() ? encodeHex(verifier) : encodeHex(signature);
}

inline std::string practiceRecoveryProof(const std::string &ownerId,
    const std::string &vaultId, const std::string &code, const std::string &message) {
  requireRecovery(message.empty() || (message.size() <= 512 &&
    (message.rfind("[\"journal-cloud/lost-device/v1\",", 0) == 0 ||
     message.rfind("[\"journal-cloud/first-device/v1\",", 0) == 0)));
  return recoveryVerifierOrSignature(ownerId, vaultId, code, message);
}

inline std::string practiceRecoveryVerifier(const std::string &ownerId,
    const std::string &vaultId, const std::string &code) {
  return practiceRecoveryProof(ownerId, vaultId, code, "");
}

inline std::string makePracticeNote(const SecretKey &vault) {
  SecretKey noteKey;
  derivePracticeKey(vault, "JnlNote1", noteKey);
  Uuid id{};
  randombytes_buf(id.data(), id.size());
  const std::string note = std::string(practiceNotePrefix) + encodeHex(id);
  EncryptedNote encrypted{};
  randombytes_buf(encrypted.data(), nonceSize);
  requireRecovery(crypto_secretbox_easy(encrypted.data() + nonceSize,
    reinterpret_cast<const unsigned char *>(note.data()), note.size(), encrypted.data(), noteKey.bytes.data()) == 0);
  return encodeHex(encrypted);
}

inline std::string openPracticeEntry(const std::string &vaultId, const std::string &secret,
    const std::string &wrapped, const std::string &entry, bool importing) {
  requireRecovery(sodium_init() >= 0);
  VaultIdentity identity{{1}, {}, 1};
  decodeHex(vaultId, identity.vault);
  SecretKey supplied, localKey, vault, noteKey;
  decodeHex(secret, supplied.bytes);
  Envelope envelope{};
  decodeHex(wrapped, envelope);
  if (!importing) derivePracticeKey(supplied, "JnlDev01", localKey);
  requireRecovery(unwrap(identity, envelope.data(), envelope.size(), importing ? supplied : localKey, vault));
  derivePracticeKey(vault, "JnlNote1", noteKey);
  EncryptedNote encrypted{};
  decodeHex(entry, encrypted);
  std::array<unsigned char, practiceNoteSize> plain{};
  requireRecovery(crypto_secretbox_open_easy(plain.data(), encrypted.data() + nonceSize,
    encrypted.size() - nonceSize, encrypted.data(), noteKey.bytes.data()) == 0);
  const std::string note(plain.begin(), plain.end());
  requireRecovery(note.compare(0, sizeof(practiceNotePrefix)-1, practiceNotePrefix) == 0);
  Uuid noteId{};
  decodeHex(note.substr(sizeof(practiceNotePrefix)-1), noteId);
  if (!importing) return note;
  SecretKey installationSecret;
  randombytes_buf(installationSecret.bytes.data(), installationSecret.bytes.size());
  derivePracticeKey(installationSecret, "JnlDev01", localKey);
  return "{\"localSecret\":\"" + encodeHex(installationSecret.bytes) + "\",\"wrapped\":\"" +
    encodeHex(wrap(identity, vault, localKey)) + "\"}";
}

inline std::string practiceRecoveryForIdentity(const VaultIdentity &identity, const std::string &code,
    const std::string &wrapped, bool creating, bool includeSampleEntry) {
  requireRecovery(sodium_init() >= 0);
  SecretKey vault, recovery;
  Envelope envelope{};
  if (creating) {
    requireRecovery(code.empty() && wrapped.empty());
    randombytes_buf(vault.bytes.data(), vault.bytes.size());
    randombytes_buf(recovery.bytes.data(), recovery.bytes.size());
    envelope = wrap(identity, vault, recovery);
  } else {
    decodeHex(code, recovery.bytes);
    decodeHex(wrapped, envelope);
    requireRecovery(unwrap(identity, envelope.data(), envelope.size(), recovery, vault));
  }
  std::array<unsigned char, crypto_hash_sha256_BYTES> digest{};
  crypto_hash_sha256(digest.data(), vault.bytes.data(), vault.bytes.size());
  if (!creating) return encodeHex(digest);
  std::string result = "{\"code\":\"" + encodeHex(recovery.bytes) + "\",\"wrapped\":\"" +
    encodeHex(envelope) + "\",\"fingerprint\":\"" + encodeHex(digest) + "\"";
  if (includeSampleEntry) result += ",\"entry\":\"" + makePracticeNote(vault) + "\"";
  return result + "}";
}

inline std::string practiceRecovery(const std::string &vaultId, const std::string &code,
    const std::string &wrapped, bool creating) {
  VaultIdentity identity{{1}, {}, 1}; // Reserved offline rehearsal owner.
  decodeHex(vaultId, identity.vault);
  return practiceRecoveryForIdentity(identity, code, wrapped, creating, true);
}

// Return an independent installation credential. The recovery secret is only used
// to authenticate and open the existing envelope and never enters the result.
inline std::string wrapPracticeVaultForDevice(const std::string &owner, const std::string &vaultId,
    const std::string &code, const std::string &wrapped) {
  requireRecovery(sodium_init() >= 0);
  VaultIdentity identity{{}, {}, 1};
  decodeHex(owner, identity.owner);
  decodeHex(vaultId, identity.vault);
  SecretKey recovery, vault, device;
  Envelope envelope{};
  decodeHex(code, recovery.bytes);
  decodeHex(wrapped, envelope);
  requireRecovery(unwrap(identity, envelope.data(), envelope.size(), recovery, vault));
  randombytes_buf(device.bytes.data(), device.bytes.size());
  return encodeHex(device.bytes) + ":" + encodeHex(wrap(identity, vault, device));
}

inline std::string practiceAccountRecovery(const std::string &ownerId, const std::string &vaultId,
    const std::string &code, const std::string &wrapped, bool creating) {
  VaultIdentity identity{{}, {}, 1};
  decodeHex(ownerId, identity.owner);
  decodeHex(vaultId, identity.vault);
  return practiceRecoveryForIdentity(identity, code, wrapped, creating, false);
}
} // namespace journal_vault_recovery
