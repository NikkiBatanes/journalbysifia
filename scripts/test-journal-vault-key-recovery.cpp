// Run "create | recover" as separate processes. The pipe carries synthetic test secrets.
#include "../native/journal-archive/SubscriberEnrollment.hpp"
#include <iostream>
#include <unistd.h>
#include <string>

using namespace journal_vault_recovery;

int main(int argc, char **argv) {
  if (sodium_init() < 0 || argc < 2) return 2;
  VaultIdentity identity{{1}, {2}, 1};
  SecretKey vault, recovery;
  Envelope envelope{};
  std::array<unsigned char, crypto_hash_sha256_BYTES> fingerprint{};
  const std::string mode(argv[1]);
  if (mode == "subscriber-proof" && argc == 8) {
    const std::string owner = argv[2], audience = argv[3], challenge = argv[4], vaultId = argv[5], device = argv[6];
    namespace subscriber = journal_subscriber_enrollment;
    decodeHex(subscriber::uuidBytes(owner), identity.owner);
    decodeHex(subscriber::uuidBytes(vaultId), identity.vault);
    randombytes_buf(vault.bytes.data(), vault.bytes.size());
    randombytes_buf(recovery.bytes.data(), recovery.bytes.size());
    envelope = wrap(identity, vault, recovery);
    crypto_hash_sha256(fingerprint.data(), vault.bytes.data(), vault.bytes.size());
    auto proof = [&] {
      return subscriber::confirm(owner, audience, challenge, vaultId, device, encodeHex(recovery.bytes),
        encodeHex(envelope), encodeHex(fingerprint));
    };
    const auto validProof = proof();
    recovery.bytes.front() ^= 1;
    try { proof(); return 1; } catch (const std::runtime_error &) {}
    recovery.bytes.front() ^= 1;
    fingerprint.front() ^= 1;
    try { proof(); return 1; } catch (const std::runtime_error &) {}
    fingerprint.front() ^= 1;
    std::cout << "{\"wrapped\":\"" << encodeHex(envelope) << "\",\"fingerprint\":\"" << encodeHex(fingerprint)
              << "\",\"proof\":" << validProof << ",\"replacement\":"
              << subscriber::replacement(owner, audience, challenge, vaultId, argv[7], encodeHex(recovery.bytes)) << "}\n";
    return 0;
  }
  if (argc != 2) return 2;
  if (mode == "create") {
    if (isatty(fileno(stdout))) return 2;
    randombytes_buf(vault.bytes.data(), vault.bytes.size());
    randombytes_buf(recovery.bytes.data(), recovery.bytes.size());
    envelope = wrap(identity, vault, recovery);
    if (envelope == wrap(identity, vault, recovery)) return 1;
    crypto_hash_sha256(fingerprint.data(), vault.bytes.data(), vault.bytes.size());
    for (const auto &part : {std::make_pair(recovery.bytes.data(), recovery.bytes.size()),
                             std::make_pair(envelope.data(), envelope.size()),
                             std::make_pair(fingerprint.data(), fingerprint.size())}) {
      std::cout.write(reinterpret_cast<const char *>(part.first), part.second);
    }
    return std::cout.good() ? 0 : 1;
  }
  if (mode != "recover") return 2;
  const std::string ownerHex = "000102030405060708090a0b0c0d0e0f";
  const std::string vaultHex = "101112131415161718191a1b1c1d1e1f";
  const std::string codeHex = ownerHex + vaultHex;
  const auto verifier = practiceRecoveryVerifier(ownerHex, vaultHex, codeHex);
  if (verifier != "19c6474cfa13045f2c6ae677732425172c40c35e8d71622bb231f6519f44ae85" ||
      practiceRecoveryVerifier(vaultHex, vaultHex, codeHex) == verifier ||
      practiceRecoveryVerifier(ownerHex, ownerHex, codeHex) == verifier ||
      practiceRecoveryVerifier(ownerHex, vaultHex, vaultHex + ownerHex) == verifier) return 1;
  const std::string message = "[\"journal-cloud/lost-device/v1\",\"test-challenge\"]";
  std::array<unsigned char,crypto_sign_ed25519_BYTES> signedChallenge{};
  std::array<unsigned char,crypto_sign_ed25519_PUBLICKEYBYTES> publicKey{};
  decodeHex(practiceRecoveryProof(ownerHex,vaultHex,codeHex,message),signedChallenge);
  decodeHex(verifier,publicKey);
  if (crypto_sign_ed25519_verify_detached(signedChallenge.data(),
      reinterpret_cast<const unsigned char *>(message.data()),message.size(),publicKey.data()) != 0) return 1;
  try { practiceRecoveryVerifier(ownerHex, vaultHex, "1234"); return 1; }
  catch (const std::runtime_error &) {}

  for (const auto &part : {std::make_pair(recovery.bytes.data(), recovery.bytes.size()),
                           std::make_pair(envelope.data(), envelope.size()),
                           std::make_pair(fingerprint.data(), fingerprint.size())}) {
    if (!std::cin.read(reinterpret_cast<char *>(part.first), part.second)) return 1;
  }
  if (std::cin.peek() != EOF || !unwrap(identity, envelope.data(), envelope.size(), recovery, vault)) return 1;
  decltype(fingerprint) recovered{};
  crypto_hash_sha256(recovered.data(), vault.bytes.data(), vault.bytes.size());
  if (recovered != fingerprint) return 1;
  auto denied = [&](const VaultIdentity &candidate, size_t length) {
    vault.bytes.fill(99);
    return !unwrap(candidate, envelope.data(), length, recovery, vault) &&
           sodium_is_zero(vault.bytes.data(), vault.bytes.size());
  };
  auto other = identity;
  other.owner[15]++;
  const auto recoverAccount = [&](const VaultIdentity &account) {
    return practiceAccountRecovery(encodeHex(account.owner), encodeHex(account.vault),
      encodeHex(recovery.bytes), encodeHex(envelope), false);
  };
  if (recoverAccount(identity) != encodeHex(fingerprint)) return 1;
  try { recoverAccount(other); return 1; } catch (const std::runtime_error &) {}
  if (!denied(other, envelope.size())) return 1;
  other = identity;
  other.vault[15]++;
  if (!denied(other, envelope.size())) return 1;
  other = identity;
  other.generation++;
  if (!denied(other, envelope.size()) || !denied(identity, envelope.size() - 1)) return 1;
  for (auto &byte : envelope) {
    byte ^= 1;
    if (!denied(identity, envelope.size())) return 1;
    byte ^= 1;
  }
  // Restore the valid key after the negative checks cleared the output buffer.
  if (!unwrap(identity, envelope.data(), envelope.size(), recovery, vault)) return 1;
  const std::string entry = makePracticeNote(vault);
  const auto deviceRecord = openPracticeEntry(encodeHex(identity.vault), encodeHex(recovery.bytes),
    encodeHex(envelope), entry, true);
  if (deviceRecord.find(encodeHex(recovery.bytes)) != std::string::npos ||
      deviceRecord.find(encodeHex(vault.bytes)) != std::string::npos) return 1;
  auto rejects = [&](const SecretKey &key, const Envelope &box, const std::string &candidate, bool importing) {
    try { openPracticeEntry(encodeHex(identity.vault), encodeHex(key.bytes), encodeHex(box), candidate, importing); }
    catch (const std::runtime_error &) { return true; }
    return false;
  };
  if (!rejects(recovery, envelope, entry, false)) return 1; // Recovery and local wrapping domains differ.
  auto altered = entry;
  altered.back() = altered.back() == 'a' ? 'b' : 'a';
  if (!rejects(recovery, envelope, altered, true)) return 1;
  SecretKey otherVault;
  randombytes_buf(otherVault.bytes.data(), otherVault.bytes.size());
  if (!rejects(recovery, envelope, makePracticeNote(otherVault), true)) return 1;
  recovery.bytes.front() ^= 1;
  if (!denied(identity, envelope.size())) return 1;
  std::cout << "Independent recovery and rejection checks passed.\n";
}
