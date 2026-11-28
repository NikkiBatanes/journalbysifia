// One synthetic journal entry with an optional PNG in the existing encrypted local snapshot format.
#pragma once
#include "PracticeVaultRecovery.hpp"
#include "LocalRestoreCursor.hpp"
#include "SyntheticTransfer.hpp"

namespace journal_cloud_practice {
constexpr size_t maxBytes = 16384;
using File = std::unique_ptr<FILE, decltype(&fclose)>;

inline std::string prepare(const std::string &code, const std::string &photoDirectory = {}) {
  const auto token = journal_fixture::freshToken();
  std::vector<unsigned char> bytes(maxBytes);
  File file(fmemopen(bytes.data(), bytes.size(), "wb"), fclose);
  journal_fixture::require(file != nullptr);
  if (photoDirectory.empty()) {
    journal_snapshot::write(file.get(), code, journal_fixture::manifest(token), {}, "", "");
  } else {
    const auto name = "practice-" + token.substr(0,8) + "-" + token.substr(8,4) + "-" +
      token.substr(12,4) + "-" + token.substr(16,4) + "-" + token.substr(20) + ".png";
    const auto path = photoDirectory + "/" + name;
    const journal_fixture::Bytes image(std::begin(journal_fixture::photo), std::end(journal_fixture::photo));
    journal_fixture::writeArchive(path, image);
    try {
      journal_snapshot::write(file.get(), code, journal_fixture::manifest(token, true),
        {{name, journal_fixture::photoDigest, sizeof(journal_fixture::photo)}}, photoDirectory.c_str(), "practice-");
    } catch (...) {
      unlink(path.c_str());
      throw;
    }
    journal_fixture::require(unlink(path.c_str()) == 0);
  }
  long length = ftell(file.get());
  journal_fixture::require(length > 0 && static_cast<size_t>(length) < bytes.size());
  std::string encoded(sodium_base64_encoded_len(length, sodium_base64_VARIANT_ORIGINAL), '\0');
  sodium_bin2base64(encoded.data(), encoded.size(), bytes.data(), length, sodium_base64_VARIANT_ORIGINAL);
  encoded.pop_back();
  return R"({"entry":")" + token + R"(","ciphertext":")" + encoded + "\"}";
}

// Stage ciphertext in the app's private cache. The cursor keeps its own open
// descriptor after unlink, and streams authenticated photo frames on demand.
inline std::string openLargePhoto(const std::string &dir, const std::string &code, const std::string &encoded) {
  constexpr size_t limit = 2 * 1024 * 1024;
  journal_fixture::require(!dir.empty() && encoded.size() <= sodium_base64_ENCODED_LEN(limit, sodium_base64_VARIANT_ORIGINAL) - 1);
  std::vector<unsigned char> bytes(limit);
  size_t length = 0;
  journal_fixture::require(sodium_base642bin(bytes.data(), bytes.size(), encoded.data(), encoded.size(),
    nullptr, &length, nullptr, sodium_base64_VARIANT_ORIGINAL) == 0 && length > maxBytes);
  auto path = dir + "/journal-cloud-photo-XXXXXX";
  const int descriptor = mkstemp(path.data());
  journal_fixture::require(descriptor >= 0);
  try {
    File stream(fdopen(descriptor, "wb"), fclose);
    if (!stream) { close(descriptor); throw std::runtime_error("Practice archive unavailable"); }
    journal_snapshot::writeBytes(stream.get(), bytes.data(), length);
    journal_fixture::require(fclose(stream.release()) == 0);
    auto preview = journal_snapshot::localRestoreCursor().preview(path.c_str(), code, true);
    journal_fixture::require(unlink(path.c_str()) == 0);
    return preview;
  } catch (...) { unlink(path.c_str()); throw; }
}

inline std::string recover(const std::string &code, const std::string &encoded, const std::string &directory = {}) {
  if (encoded.size() > sodium_base64_ENCODED_LEN(maxBytes, sodium_base64_VARIANT_ORIGINAL) - 1)
    return openLargePhoto(directory, code, encoded);
  journal_fixture::require(!encoded.empty() && encoded.size() <= sodium_base64_encoded_len(maxBytes, sodium_base64_VARIANT_ORIGINAL));
  std::vector<unsigned char> bytes(maxBytes);
  size_t length = 0;
  journal_fixture::require(sodium_base642bin(bytes.data(), bytes.size(), encoded.data(), encoded.size(),
    nullptr, &length, nullptr, sodium_base64_VARIANT_ORIGINAL) == 0 && length > 0);
  File file(fmemopen(bytes.data(), length, "rb"), fclose);
  journal_fixture::require(file != nullptr);
  journal_snapshot::Reader reader(file.get(), code);
  journal_fixture::require(reader.next(maxBytes) == crypto_secretstream_xchacha20poly1305_TAG_PUSH);
  std::string document(reader.plain.begin(), reader.plain.end());
  const std::string marker = "\"content\":\"synthetic-";
  const auto start = document.find(marker);
  journal_fixture::require(start != std::string::npos);
  const auto token = document.substr(start + marker.size(), 32);
  journal_fixture::require(token.size() == 32 && token.find_first_not_of("0123456789abcdef") == std::string::npos);
  const bool hasPhoto = document == journal_fixture::manifest(token, true);
  journal_fixture::require(hasPhoto || document == journal_fixture::manifest(token));
  std::vector<journal_snapshot::Source> sources;
  if (hasPhoto) sources.push_back({"", journal_fixture::photoDigest, sizeof(journal_fixture::photo)});
  journal_snapshot::Bytes image;
  journal_snapshot::verifiedPhotoFrames(reader, file.get(), sources, [](const auto &) {},
    [&](const auto &chunk) { image.insert(image.end(), chunk.begin(), chunk.end()); }, [](const auto &) {});
  std::string photo;
  if (hasPhoto) {
    char encodedPhoto[sodium_base64_ENCODED_LEN(sizeof(journal_fixture::photo), sodium_base64_VARIANT_ORIGINAL)];
    sodium_bin2base64(encodedPhoto, sizeof(encodedPhoto), image.data(), image.size(), sodium_base64_VARIANT_ORIGINAL);
    photo = std::string(R"(,"photo":{"assetId":")") + journal_fixture::assetId + R"(","byteLength":)" +
      std::to_string(image.size()) + R"(,"base64":")" + encodedPhoto + R"("})";
  }
  return R"({"containerByteLength":)" + std::to_string(length) + photo + R"(,"manifest":)" + document + "}";
}

// Each immutable cloud snapshot gets a separate archive secret. Only the
// ciphertext and public snapshot ID leave the device. Local exports retain
// their own portable recovery codes.
inline std::string vaultSnapshot(const std::string &ownerId, const std::string &vaultId,
    const std::string &code, const std::string &wrapped, const std::string &snapshotId,
    const std::string &encoded, const std::string &directory, bool creating) {
  using namespace journal_vault_recovery;
  requireRecovery(sodium_init() >= 0 && (creating == encoded.empty()));
  VaultIdentity identity{{}, {}, 1};
  Uuid snapshot{};
  decodeHex(ownerId, identity.owner);
  decodeHex(vaultId, identity.vault);
  decodeHex(snapshotId, snapshot);
  SecretKey recovery, vault, snapshotDomain;
  Envelope envelope{};
  decodeHex(code, recovery.bytes);
  decodeHex(wrapped, envelope);
  requireRecovery(unwrap(identity, envelope.data(), envelope.size(), recovery, vault));
  derivePracticeKey(vault, "JnlSnp01", snapshotDomain);
  SecretKey derived;
  constexpr size_t secretSize = 16; // The snapshot format accepts 128-bit hex secrets.
  requireRecovery(crypto_generichash(derived.bytes.data(), secretSize, snapshot.data(), snapshot.size(),
    snapshotDomain.bytes.data(), snapshotDomain.bytes.size()) == 0);
  std::string archiveCode(secretSize * 2 + 1, '\0');
  sodium_bin2hex(archiveCode.data(), archiveCode.size(), derived.bytes.data(), secretSize);
  archiveCode.pop_back();
  struct ClearArchiveCode {
    std::string &code;
    ~ClearArchiveCode() { sodium_memzero(code.data(), code.size()); }
  } cleanup{archiveCode};
  return creating ? prepare(archiveCode, directory) : recover(archiveCode, encoded, directory);
}
} // namespace journal_cloud_practice
