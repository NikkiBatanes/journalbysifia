#pragma once
#include "PracticeVaultRecovery.hpp"

namespace journal_subscriber_enrollment {
using journal_vault_recovery::requireRecovery;

inline bool lowerHex(char c) {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
}

inline std::string uuidBytes(const std::string &id) {
  requireRecovery(id.size() == 36);
  std::string hex;
  for (size_t i = 0; i < id.size(); ++i) {
    if (i == 8 || i == 13 || i == 18 || i == 23) requireRecovery(id[i] == '-');
    else { requireRecovery(lowerHex(id[i])); hex += id[i]; }
  }
  return hex;
}

inline void validateProofFields(const std::string &audience, const std::string &challenge,
    const std::string &device) {
  uuidBytes(challenge);
  requireRecovery(!audience.empty() && audience.size() <= 100 &&
    std::all_of(audience.begin(), audience.end(), [](char c) {
      return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
    }));
  requireRecovery(device.size() == 130 && device.compare(0, 2, "04") == 0 &&
    std::all_of(device.begin(), device.end(), lowerHex));
}

// The replacement phone knows the recovery code before it receives the encrypted envelope.
inline std::string replacement(const std::string &owner, const std::string &audience,
    const std::string &challenge, const std::string &vault, const std::string &device,
    const std::string &code) {
  using namespace journal_vault_recovery;
  const auto ownerHex = uuidBytes(owner), vaultHex = uuidBytes(vault);
  validateProofFields(audience, challenge, device);
  const std::string message = R"(["journal-cloud/subscriber-replacement/v1",")" + audience +
    R"(",")" + owner + R"(",")" + challenge + R"(",")" + vault + R"(",")" + device + R"("])";
  const auto verifier = recoveryVerifierOrSignature(ownerHex, vaultHex, code, "");
  const auto signature = recoveryVerifierOrSignature(ownerHex, vaultHex, code, message);
  return R"({"verifierHex":")" + verifier + R"(","recoverySignatureHex":")" + signature + R"("})";
}

// The recovery code must open this exact envelope before we sign the server challenge.
inline std::string confirm(const std::string &owner, const std::string &audience,
    const std::string &challenge, const std::string &vault, const std::string &device,
    const std::string &code, const std::string &wrapped, const std::string &fingerprint) {
  using namespace journal_vault_recovery;
  const auto ownerHex = uuidBytes(owner), vaultHex = uuidBytes(vault);
  validateProofFields(audience, challenge, device);
  requireRecovery(std::all_of(wrapped.begin(), wrapped.end(), lowerHex) &&
    practiceAccountRecovery(ownerHex, vaultHex, code, wrapped, false) == fingerprint);
  const auto verifier = recoveryVerifierOrSignature(ownerHex, vaultHex, code, "");
  const std::string material = "[\"" + device + "\",\"" + wrapped + "\",\"" + fingerprint + "\",\"" + verifier + "\"]";
  std::array<unsigned char, crypto_hash_sha256_BYTES> digest{};
  crypto_hash_sha256(digest.data(), reinterpret_cast<const unsigned char *>(material.data()), material.size());
  const auto commitment = encodeHex(digest);
  const std::string message = "[\"journal-cloud/subscriber-device/v1\",\"" + audience + "\",\"" +
    owner + "\",\"" + challenge + "\",\"" + vault + "\",\"" + commitment + "\"]";
  const auto signature = recoveryVerifierOrSignature(ownerHex, vaultHex, code, message);
  return "{\"commitment\":\"" + commitment + "\",\"verifierHex\":\"" + verifier +
    "\",\"recoverySignatureHex\":\"" + signature + "\"}";
}
}
