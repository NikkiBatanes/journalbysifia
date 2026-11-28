#include "../native/journal-archive/ManagedPickerPhoto.hpp"
#include "../native/journal-archive/LocalSnapshotCheck.hpp"
#include <cassert>
#include <filesystem>
#include <fstream>
#include <iterator>

namespace fs = std::filesystem;
std::string contents(const fs::path &path) {
  std::ifstream file(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
}
template<class Action> void rejects(Action action) {
  try { action(); } catch (const std::exception &) {return;}
  throw std::runtime_error("Expected rejection");
}
int main(int argc, char **argv) {
  auto pattern = ((argc > 1 ? fs::path(argv[1]) : fs::temp_directory_path()) / "journal-managed-photo-XXXXXX").string();
  assert(mkdtemp(pattern.data()));
  const fs::path root(pattern), vault = root / "vault", cache = root / "cache";
  fs::create_directory(vault);
  fs::create_directory(cache);
  const std::string key(64, 'a'), leaf = "4b64da39-ee42-4cbd-9bbf-c34aea604801.jpg";
  const std::string image = "\xff\xd8\xff" "private synthetic journal photo";
  for (std::string prefix : {"", "rn_image_picker_lib_temp_"}) {
    auto access = [&](bool save, const std::string &secret) {
      journal_media::accessPhoto(vault.c_str(), cache.c_str(), prefix, leaf, secret, save);
    };
    const auto source = cache / (prefix + leaf), encrypted = vault / (leaf + ".enc");
    std::ofstream(source, std::ios::binary) << image;
    access(true, key);
    const auto original = contents(encrypted);
    assert(original.find(image) == std::string::npos);
    access(true, key);
    assert(contents(encrypted) == original);
    fs::remove(source);
    rejects([&] {access(false, std::string(64, 'b'));});
    assert(!fs::exists(source));
    access(false, key);
    assert(contents(source) == image);
    journal_snapshot::Hash hash;
    hash.update(reinterpret_cast<const unsigned char *>(image.data()), image.size());
    journal_snapshot::roundTrip(cache.c_str(), prefix.c_str(), "synthetic manifest",
      {{prefix + leaf, hash.finish(), static_cast<long long>(image.size())}});
    fs::remove(source);
    std::ofstream(encrypted, std::ios::binary) << original.substr(0, original.size() - 1);
    rejects([&] {access(false, key);});
    assert(!fs::exists(source));
    fs::remove(encrypted);
    std::ofstream(source, std::ios::binary) << "not a JPEG";
    rejects([&] {access(true, key);});
    assert(!fs::exists(encrypted));
    fs::remove(source);
  }
  rejects([&] {journal_media::checkLeaf("../" + leaf);});
  fs::remove_all(root);
}
