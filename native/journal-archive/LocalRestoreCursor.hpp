// Development-only. Keep one authenticated picker stream available until the
// user confirms or dismisses the preview. Never put a whole photo on the bridge.
#pragma once
#include "DeviceRestoreSample.hpp"
#include <mutex>
#include <sys/file.h>
#include "ManagedPickerPhoto.hpp"

namespace journal_snapshot {
class LocalRestoreCursor {
  std::mutex mutex;
  std::unique_ptr<FILE, decltype(&fclose)> file{nullptr, fclose};
  std::unique_ptr<Reader> reader;
  std::string token;
  bool practice = false;
  Hash photoHash;
  long long photoBytes = 0;
  long long totalBytes = 0;
  size_t photoCount = 0;

  void clear() {
    reader.reset();
    file.reset();
    token.clear();
    practice = false;
    photoBytes = totalBytes = 0;
    photoCount = 0;
    crypto_hash_sha256_init(&photoHash.state);
  }

public:
  std::string preview(const char *path, const std::string &code, bool cloudPhotoFixture = false) {
    std::lock_guard<std::mutex> lock(mutex);
    clear();
    auto document = inspectDeviceSnapshot(path, code);
    const auto end = document.find('\n');
    check(end != std::string::npos);
    const std::string_view manifest(document.data() + end + 1, document.size() - end - 1);
    Hash hash;
    hash.update(reinterpret_cast<const unsigned char *>(manifest.data()), manifest.size());
    const auto digest = hash.finish();
    if (cloudPhotoFixture) check(digest == "de754c630196c6dcf7b138ef593aa016b776c5e3ac13e344ea65a491c4d30ac2");
    // SQLCipher candidate is approved only for synthetic data. Only these two
    // generated manifests can opt in. The existing Files preview still accepts all.
    practice = cloudPhotoFixture || digest == "2ad3dea728c75f2ce393fb34803d80b4e349e01c0b0c49a275460d0b80762e57" ||
               digest == "fa9e27deee1db795cf7de13c0364183c5f489273e9711a9141894fdd18660dca";
    if (!practice && document.substr(0, end).find("\"photos\":[]") != std::string::npos) return document;
    try {
      file.reset(fopen(path, "rb"));
      check(bool(file));
      reader = std::make_unique<Reader>(file.get(), code);
      check(reader->next(maxManifest) == crypto_secretstream_xchacha20poly1305_TAG_PUSH &&
            reader->plain.size() == manifest.size() && !memcmp(reader->plain.data(), manifest.data(), manifest.size()));
      unsigned char random[16];
      char hex[33];
      randombytes_buf(random, sizeof(random));
      token = sodium_bin2hex(hex, sizeof(hex), random, sizeof(random));
      document.insert(end - 1, ",\"mediaRestoreToken\":\"" + token + "\"");
      if (practice) document.insert(end - 1, ",\"restoreToken\":\"" + token + "\"");
      return document;
    } catch (...) { clear(); throw; }
  }

  void restoreMedia(const std::string &id, const char *vault, std::string_view keyHex, std::string_view rows) {
    std::lock_guard<std::mutex> lock(mutex);
    check(reader && id == token && totalBytes == 0 && photoCount == 0);
    try {
      const auto sources = sourcesFrom(rows, "");
      auto key = journal_media::photoKey(keyHex);
      journal_attachment::Descriptor dir(open(vault, O_RDONLY | O_DIRECTORY | O_NOFOLLOW));
      // The OS drops the directory lock on process death. Reclaim the one
      // unfinished ciphertext before retrying. Completed photos are immutable.
      check(flock(dir.fd, LOCK_EX | LOCK_NB) == 0);
      check(unlinkat(dir.fd, journal_media::pendingRestorePhoto, 0) == 0 || errno == ENOENT);
      std::unique_ptr<journal_media::ClearBytes> plain;
      verifiedPhotoFrames(*reader, file.get(), sources, [&](const Source &source) {
        if (source.name == "-") return;
        journal_media::checkLeaf(source.name);
        check(source.length <= static_cast<long long>(journal_media::limit));
        plain = std::make_unique<journal_media::ClearBytes>();
        plain->reserve(static_cast<size_t>(source.length));
      }, [&](const Bytes &chunk) {
        if (plain) plain->insert(plain->end(), chunk.begin(), chunk.end());
      }, [&](const Source &source) {
        if (plain) journal_media::restorePhoto(dir.fd, source.name, key, *plain);
        plain.reset();
      });
      clear();
    } catch (...) { clear(); throw; }
  }

  std::string next(const std::string &id, bool discard) {
    std::lock_guard<std::mutex> lock(mutex);
    if (discard) {
      if (id == token) clear();
      return {};
    }
    check(reader && practice && id == token);
    try {
      auto tag = reader->next(maxChunk);
      const auto &bytes = reader->plain;
      if (tag == crypto_secretstream_xchacha20poly1305_TAG_FINAL) {
        check(bytes.empty() && !photoBytes && fgetc(file.get()) == EOF && !ferror(file.get()));
        clear();
        return "final";
      }
      if (tag == crypto_secretstream_xchacha20poly1305_TAG_PUSH) {
        check(bytes.empty() && photoBytes > 0 && ++photoCount <= 10000);
        auto result = "end:" + std::to_string(photoBytes) + ":" + photoHash.finish();
        photoBytes = 0;
        crypto_hash_sha256_init(&photoHash.state);
        return result;
      }
      check(tag == crypto_secretstream_xchacha20poly1305_TAG_MESSAGE && !bytes.empty());
      photoBytes += bytes.size();
      totalBytes += bytes.size();
      check(photoBytes <= 512LL * 1024 * 1024 && totalBytes <= maxPhotosBytes);
      photoHash.update(bytes.data(), bytes.size());
      std::string encoded(sodium_base64_ENCODED_LEN(bytes.size(), sodium_base64_VARIANT_ORIGINAL), '\0');
      sodium_bin2base64(encoded.data(), encoded.size(), bytes.data(), bytes.size(), sodium_base64_VARIANT_ORIGINAL);
      encoded.pop_back();
      return encoded;
    } catch (...) { clear(); throw; }
  }
};

inline LocalRestoreCursor &localRestoreCursor() {
  static LocalRestoreCursor cursor;
  return cursor;
}
} // namespace journal_snapshot
