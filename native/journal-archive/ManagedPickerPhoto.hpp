// A device-keyed, immutable JPEG/PNG. Only the display copy lives in the picker cache.
#pragma once
#include "PickerPhoto.hpp"
#include "StageEncryptedAttachment.hpp"
#include <vector>

namespace journal_media {
using journal_attachment::check;
using journal_attachment::Descriptor;
constexpr size_t limit = 16 * 1024 * 1024;
constexpr size_t nonceBytes = crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
constexpr size_t tagBytes = crypto_aead_xchacha20poly1305_ietf_ABYTES;
struct ClearBytes : std::vector<unsigned char> {
  using vector::vector;
  ~ClearBytes() { if (!empty()) sodium_memzero(data(), size()); }
};

inline void checkLeaf(const std::string &leaf) {
  const auto dot = leaf.find('.');
  check(dot == 36 && journal_picker::uuid(leaf.substr(0, dot)));
  const auto ext = leaf.substr(dot + 1);
  check(ext == "jpeg" || ext == "jpg" || ext == "png");
}

inline void publish(int dir, const std::string &name, const unsigned char *data, size_t size, const char *restoreTemp = nullptr) {
  unsigned char random[16];
  char hex[33];
  randombytes_buf(random, sizeof(random));
  const auto tmp = restoreTemp ? std::string(restoreTemp) : std::string("partial-") + sodium_bin2hex(hex, sizeof(hex), random, sizeof(random));
  Descriptor file(openat(dir, tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600));
  try {
    for (size_t offset = 0; offset < size;) {
      const auto n = write(file.fd, data + offset, size - offset);
      if (n < 0 && errno == EINTR) continue;
      check(n > 0);
      offset += n;
    }
    check(fsync(file.fd) == 0);
#ifdef __ANDROID__
    check(syscall(__NR_renameat2, dir, tmp.c_str(), dir, name.c_str(), RENAME_NOREPLACE) == 0);
#else
    check(linkat(dir, tmp.c_str(), dir, name.c_str(), 0) == 0);
    check(unlinkat(dir, tmp.c_str(), 0) == 0);
#endif
    check(fsync(dir) == 0);
  } catch (...) {
    unlinkat(dir, tmp.c_str(), 0);
    throw;
  }
}

inline ClearBytes photoKey(std::string_view hex) {
  ClearBytes key(crypto_aead_xchacha20poly1305_ietf_KEYBYTES);
  check(hex.size() == 2 * key.size() &&
    sodium_hex2bin(key.data(), key.size(), hex.data(), hex.size(), nullptr, nullptr, nullptr) == 0);
  return key;
}

inline void sealPhoto(int dir, const std::string &leaf, const ClearBytes &key, const ClearBytes &plain,
                      const char *restoreTemp = nullptr) {
  const auto aad = reinterpret_cast<const unsigned char *>(leaf.data());
  std::vector<unsigned char> sealed(nonceBytes + plain.size() + tagBytes);
  randombytes_buf(sealed.data(), nonceBytes);
  check(crypto_aead_xchacha20poly1305_ietf_encrypt(sealed.data() + nonceBytes, nullptr,
    plain.data(), plain.size(), aad, leaf.size(), nullptr, sealed.data(), key.data()) == 0);
  publish(dir, leaf + ".enc", sealed.data(), sealed.size(), restoreTemp);
}

inline ClearBytes readPhoto(int fd, const std::string &leaf, const ClearBytes &key) {
  const auto aad = reinterpret_cast<const unsigned char *>(leaf.data());
  struct stat st{};
  check(fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size > static_cast<off_t>(nonceBytes + tagBytes) &&
        st.st_size <= static_cast<off_t>(nonceBytes + limit + tagBytes));
  std::vector<unsigned char> sealed(static_cast<size_t>(st.st_size));
  for (size_t offset = 0; offset < sealed.size();) {
    const auto n = read(fd, sealed.data() + offset, sealed.size() - offset);
    if (n < 0 && errno == EINTR) continue;
    check(n > 0);
    offset += n;
  }
  ClearBytes plain(sealed.size() - nonceBytes - tagBytes);
  check(crypto_aead_xchacha20poly1305_ietf_decrypt(plain.data(), nullptr, nullptr,
    sealed.data() + nonceBytes, sealed.size() - nonceBytes, aad, leaf.size(), sealed.data(), key.data()) == 0);
  return plain;
}

constexpr char pendingRestorePhoto[] = "restore-photo.pending";

// Restore retries may find ciphertext already published before the entry transaction.
inline void restorePhoto(int dir, const std::string &leaf, const ClearBytes &key, const ClearBytes &plain) {
  checkLeaf(leaf);
  check(!plain.empty() && plain.size() <= limit);
  const unsigned char png[] = {137,80,78,71,13,10,26,10};
  const bool jpeg = leaf.substr(37) != "png";
  check(jpeg ? plain.size() >= 3 && plain[0] == 255 && plain[1] == 216 && plain[2] == 255
             : plain.size() >= sizeof(png) && !memcmp(plain.data(), png, sizeof(png)));
  journal_picker::FileHandle existing(openat(dir, (leaf + ".enc").c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK));
  if (existing.fd >= 0) {
    check(readPhoto(existing.fd, leaf, key) == plain);
    return;
  }
  check(errno == ENOENT);
  sealPhoto(dir, leaf, key, plain, pendingRestorePhoto);
}

inline void accessPhoto(const char *vault, const char *cache, const std::string &prefix,
                        const std::string &leaf, std::string_view hex, bool importing) {
  checkLeaf(leaf);
  check(sodium_init() >= 0);
  auto key = photoKey(hex);
  Descriptor dir(open(vault, O_RDONLY | O_DIRECTORY | O_NOFOLLOW));
  const auto name = leaf + ".enc";
  const auto pickerName = prefix + leaf;
  journal_picker::FileHandle file(openat(dir.fd, name.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK));
  if (file.fd < 0) {
    check(errno == ENOENT && importing);
    Descriptor cacheDir(open(cache, O_RDONLY | O_DIRECTORY | O_NOFOLLOW));
    struct stat source{};
    check(fstatat(cacheDir.fd, pickerName.c_str(), &source, AT_SYMLINK_NOFOLLOW) == 0 &&
      S_ISREG(source.st_mode) && source.st_size > 0 && source.st_size <= static_cast<off_t>(limit));
    ClearBytes plain(static_cast<size_t>(source.st_size));
    size_t copied = 0;
    const auto length = journal_picker::capture(cache, pickerName, prefix, source.st_size,
      [&](const unsigned char *p, size_t n) {
        check(n <= plain.size() - copied);
        memcpy(plain.data() + copied, p, n);
        copied += n;
      });
    check(length == source.st_size && copied == plain.size());
    sealPhoto(dir.fd, leaf, key, plain);
    return;
  }

  auto plain = readPhoto(file.fd, leaf, key);
  size_t offset = 0;
  const auto cached = journal_picker::capture(cache, pickerName, prefix, plain.size(),
    [&](const unsigned char *p, size_t n) {
      check(n <= plain.size() - offset && memcmp(plain.data() + offset, p, n) == 0);
      offset += n;
    });
  if (cached == journal_picker::missing && !importing) {
    Descriptor cacheDir(open(cache, O_RDONLY | O_DIRECTORY | O_NOFOLLOW));
    publish(cacheDir.fd, pickerName, plain.data(), plain.size());
  } else {
    check(cached == static_cast<long long>(plain.size()));
  }
}
} // namespace journal_media
