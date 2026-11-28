// Binary recovery envelope v1 for the native Journal Cloud enrollment rehearsal.
#pragma once

#include <sodium.h>
#include <algorithm>
#include <array>
#include <cstdint>

namespace journal_vault_recovery {

struct SecretKey {
  std::array<unsigned char, crypto_aead_xchacha20poly1305_ietf_KEYBYTES> bytes{};
  SecretKey() = default;
  SecretKey(const SecretKey &) = delete;
  SecretKey &operator=(const SecretKey &) = delete;
  ~SecretKey() { sodium_memzero(bytes.data(), bytes.size()); }
};

using Uuid = std::array<unsigned char, 16>;
struct VaultIdentity {
  Uuid owner;
  Uuid vault;
  uint32_t generation;
};

constexpr unsigned char version = 1;
constexpr size_t nonceSize = crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
constexpr size_t keySize = crypto_aead_xchacha20poly1305_ietf_KEYBYTES;
using Envelope = std::array<unsigned char, 1 + nonceSize + keySize + crypto_aead_xchacha20poly1305_ietf_ABYTES>;

inline auto associatedData(const VaultIdentity &identity) {
  constexpr char domain[] = "JournalBySiFia/vault-recovery";
  std::array<unsigned char, sizeof(domain) - 1 + 1 + 16 + 16 + 4> data{};
  auto out = std::copy(std::begin(domain), std::end(domain) - 1, data.begin());
  *out++ = version;
  out = std::copy(identity.owner.begin(), identity.owner.end(), out);
  out = std::copy(identity.vault.begin(), identity.vault.end(), out);
  for (int shift = 24; shift >= 0; shift -= 8) {
    *out++ = static_cast<unsigned char>(identity.generation >> shift);
  }
  return data;
}

// The caller initializes libsodium and generates independent vault and recovery keys.
inline Envelope wrap(const VaultIdentity &identity, const SecretKey &vault, const SecretKey &recovery) {
  Envelope result{};
  result.front() = version;
  auto nonce = result.data() + 1;
  randombytes_buf(nonce, nonceSize);
  auto aad = associatedData(identity);
  crypto_aead_xchacha20poly1305_ietf_encrypt(nonce + nonceSize, nullptr, vault.bytes.data(),
    vault.bytes.size(), aad.data(), aad.size(), nullptr, nonce, recovery.bytes.data());
  return result;
}

inline bool unwrap(const VaultIdentity &identity, const unsigned char *input, size_t length,
                   const SecretKey &recovery, SecretKey &vault) {
  sodium_memzero(vault.bytes.data(), vault.bytes.size());
  if (!input || length != Envelope{}.size() || input[0] != version) return false;
  auto aad = associatedData(identity);
  auto nonce = input + 1;
  return crypto_aead_xchacha20poly1305_ietf_decrypt(vault.bytes.data(), nullptr, nullptr,
    nonce + nonceSize, length - 1 - nonceSize, aad.data(), aad.size(), nonce, recovery.bytes.data()) == 0;
}

} // namespace journal_vault_recovery
