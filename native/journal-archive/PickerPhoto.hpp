// Read the app's own image-picker files without following links.
#pragma once
#include <algorithm>
#include <array>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <string>
#include <string_view>
#include <sys/stat.h>
#include <unistd.h>

namespace journal_picker {
struct FileHandle {
  int fd;
  ~FileHandle() { if (fd >= 0) close(fd); }
  FileHandle(const FileHandle &) = delete;
  explicit FileHandle(int value) : fd(value) {}
};
inline bool uuid(std::string_view name) {
  if (name.size() != 36) return false;
  for (size_t i = 0; i < name.size(); ++i) {
    char c = name[i];
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (c != '-') return false;
    } else if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f') && !(c >= 'A' && c <= 'F')) return false;
  }
  return true;
}

inline bool attachmentHeader(std::string_view ext, const unsigned char *header, size_t size) {
  const unsigned char png[] = {137,80,78,71,13,10,26,10};
  if (ext == "png") return size >= 8 && memcmp(header, png, 8) == 0;
  if (ext == "m4a") return size >= 12 && memcmp(header + 4, "ftyp", 4) == 0;
  return (ext == "jpg" || ext == "jpeg") && size >= 3 && header[0] == 255 && header[1] == 216 && header[2] == 255;
}

// Positive values are bytes read. Negative results distinguish a missing file,
// an unsupported reference/image, a read failure and a budget limit.
constexpr long long missing = -1, unsupported = -2, unreadable = -3, tooLarge = -4;
inline bool sameVersion(const struct stat &a, const struct stat &b) {
#ifdef __APPLE__
  const auto am = a.st_mtimespec, bm = b.st_mtimespec, ac = a.st_ctimespec, bc = b.st_ctimespec;
#else
  const auto am = a.st_mtim, bm = b.st_mtim, ac = a.st_ctim, bc = b.st_ctim;
#endif
  return a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_size == b.st_size &&
         am.tv_sec == bm.tv_sec && am.tv_nsec == bm.tv_nsec &&
         ac.tv_sec == bc.tv_sec && ac.tv_nsec == bc.tv_nsec;
}

// The sink owns an unpublished destination. Discard its bytes on any failure.
template<typename Sink>
inline long long capture(const char *directory, std::string_view name, std::string_view prefix,
                         long long budget, Sink sink) {
  if (name.substr(0, prefix.size()) != prefix) return unsupported;
  auto leaf = name.substr(prefix.size());
  auto dot = leaf.find('.');
  if (dot != 36 || !uuid(leaf.substr(0, dot))) return unsupported;
  const auto ext = leaf.substr(dot + 1);
  if (ext != "jpg" && ext != "jpeg" && ext != "png" && ext != "m4a") return unsupported;
  FileHandle dir(open(directory, O_RDONLY | O_DIRECTORY | O_CLOEXEC));
  if (dir.fd < 0) return unreadable;
  FileHandle file(openat(dir.fd, std::string(name).c_str(), O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK));
  if (file.fd < 0) return errno == ENOENT ? missing : unreadable;
  struct stat before{}, after{};
  if (fstat(file.fd, &before) || !S_ISREG(before.st_mode) || before.st_size <= 0) return unreadable;
  if (before.st_size > std::min(budget, 512LL * 1024 * 1024)) return tooLarge;
  std::array<unsigned char, 32768> chunk;
  long long total = 0;
  std::array<unsigned char, 12> header{};
  while (total < before.st_size) {
    const size_t size = static_cast<size_t>(std::min<long long>(chunk.size(), before.st_size - total));
    const auto n = read(file.fd, chunk.data(), size);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return unreadable;
    if (total < 12) std::memcpy(header.data() + total, chunk.data(), std::min<long long>(12 - total, n));
    sink(chunk.data(), static_cast<size_t>(n));
    total += n;
  }
  struct stat named{};
  if (fstat(file.fd, &after) || !sameVersion(before, after) ||
      fstatat(dir.fd, std::string(name).c_str(), &named, AT_SYMLINK_NOFOLLOW) || !sameVersion(after, named)) return unreadable;
  if (!attachmentHeader(ext, header.data(), static_cast<size_t>(std::min<long long>(total, 12)))) return unsupported;
  return total;
}

inline long long inspect(const char *directory, std::string_view name, std::string_view prefix, long long budget) {
  return capture(directory, name, prefix, budget, [](const unsigned char *, size_t) {});
}
}
