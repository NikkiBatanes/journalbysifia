// Both mobile platforms use the same vault-bound key and streaming archive format.
#pragma once
#include "LocalRestoreCursor.hpp"
#include "PracticeVaultRecovery.hpp"

namespace journal_cloud_snapshot {
template<typename Operation>
inline std::string withArchiveCode(const std::string &ownerId, const std::string &vaultId,
    const std::string &code, const std::string &wrapped, const std::string &snapshotId, Operation operation) {
  using namespace journal_vault_recovery;
  requireRecovery(sodium_init() >= 0);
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
  return operation(archiveCode);
}

// The transport supplies a private staging directory. Return only a completed,
// authenticated file. A fresh filename keeps overlapping jobs independent.
template<typename Writer>
inline std::string stageFile(const std::string &directory, Writer writer) {
  using namespace journal_snapshot;
  auto path = directory + "/journal-vault-XXXXXX";
  const int descriptor = mkstemp(path.data());
  check(descriptor >= 0);
  try {
    std::unique_ptr<FILE, decltype(&fclose)> file(fdopen(descriptor, "w+b"), fclose);
    if (!file) { close(descriptor); check(false); }
    writer(file.get());
    check(fclose(file.release()) == 0);
    return path;
  } catch (...) { unlink(path.c_str()); throw; }
}

inline std::string stage(const std::string &directory, const std::string &archiveCode,
    std::string_view manifest, const std::vector<journal_snapshot::Source> &sources, const char *prefix) {
  return stageFile(directory, [&](FILE *file) {
    journal_snapshot::write(file, archiveCode, manifest, sources, directory.c_str(), prefix);
    journal_snapshot::check(fseek(file, 0, SEEK_SET) == 0);
    journal_snapshot::verify(file, archiveCode, manifest, sources);
  });
}

inline std::string filePath(const std::string &directory, const std::string &leaf) {
  constexpr std::string_view prefix = "journal-vault-";
  journal_snapshot::check(leaf.size() == prefix.size() + 6 && leaf.compare(0, prefix.size(), prefix) == 0 &&
    leaf.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", prefix.size()) == std::string::npos);
  return directory + "/" + leaf;
}

constexpr size_t subscriberLimit = 12 * 1024 * 1024;
constexpr size_t practiceLimit = 2 * 1024 * 1024;
constexpr size_t encodedLimit = 4 * ((practiceLimit + 2) / 3);

// Read only a validated range of the staged, encrypted regular file. A zero
// expected size selects the older, bounded whole-file transport.
inline std::string encodeVaultRange(const std::string &directory, const std::string &leaf,
    size_t offset, size_t expectedSize, size_t rangeLimit) {
  using journal_snapshot::check;
  const auto path = filePath(directory, leaf);
  const int fd = open(path.c_str(), O_RDONLY | O_NOFOLLOW);
  check(fd >= 0);
  std::unique_ptr<FILE, decltype(&fclose)> file(fdopen(fd, "rb"), fclose);
  if (!file) { close(fd); check(false); }
  struct stat info{};
  check(fstat(fd, &info) == 0 && S_ISREG(info.st_mode) && info.st_size > 0);
  const auto size = static_cast<uint64_t>(info.st_size);
  check(expectedSize ? size == expectedSize : size <= rangeLimit);
  check(offset < size && fseeko(file.get(), static_cast<off_t>(offset), SEEK_SET) == 0);
  std::vector<unsigned char> bytes(static_cast<size_t>(std::min<uint64_t>(rangeLimit, size - offset)));
  check(fread(bytes.data(), 1, bytes.size(), file.get()) == bytes.size() && !ferror(file.get()));
  std::string result(sodium_base64_encoded_len(bytes.size(), sodium_base64_VARIANT_ORIGINAL), '\0');
  sodium_bin2base64(result.data(), result.size(), bytes.data(), bytes.size(), sodium_base64_VARIANT_ORIGINAL);
  result.pop_back();
  return result;
}

inline std::string encodePracticeFile(const std::string &directory, const std::string &leaf) {
  return encodeVaultRange(directory, leaf, 0, 0, practiceLimit);
}

inline std::string encodeSubscriberPart(const std::string &directory, const std::string &leaf,
    double offset, double size) {
  constexpr size_t partBytes = 192 * 1024; // divisible by three for concatenating base64 parts
  journal_snapshot::check(size >= 1 && size <= INT32_MAX && offset >= 0 && offset < size);
  const auto start = static_cast<size_t>(offset);
  const auto total = static_cast<size_t>(size);
  journal_snapshot::check(start == offset && total == size && start % partBytes == 0);
  return encodeVaultRange(directory, leaf, start, total, partBytes);
}

inline std::string stagePracticeDownload(const std::string &directory, std::string_view encoded, size_t limit = practiceLimit) {
  using journal_snapshot::check;
  check(!encoded.empty() && encoded.size() <= 4 * ((limit + 2) / 3) && encoded.size() % 4 == 0);
  std::vector<unsigned char> bytes(std::min(limit, encoded.size() / 4 * 3));
  size_t size = 0;
  check(sodium_base642bin(bytes.data(), bytes.size(), encoded.data(), encoded.size(), nullptr,
    &size, nullptr, sodium_base64_VARIANT_ORIGINAL) == 0 && size > 0);
  const auto path = stageFile(directory, [&](FILE *file) { journal_snapshot::writeBytes(file, bytes.data(), size); });
  return path.substr(path.rfind('/') + 1);
}

inline std::string preview(const std::string &directory, const std::string &leaf, const std::string &archiveCode,
    bool preparePhotoImport = false) {
  const auto path = filePath(directory, leaf);
  struct stat info{};
  journal_snapshot::check(lstat(path.c_str(), &info) == 0 && S_ISREG(info.st_mode));
  if (preparePhotoImport) return journal_snapshot::localRestoreCursor().preview(path.c_str(), archiveCode);
  return journal_snapshot::inspectDocument(path.c_str(), archiveCode);
}
} // namespace journal_cloud_snapshot
