// Run "interrupt" and then "retry" in separate processes, with the same empty QA directory.
#include "../native/journal-archive/LocalRestoreCursor.hpp"
#include <filesystem>
#include <fstream>
#include <iterator>
#include <iostream>

namespace fs = std::filesystem;
namespace js = journal_snapshot;
std::string contents(const fs::path &path) {
  std::ifstream file(path, std::ios::binary);
  return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
}
template<class Action> void rejects(Action action) {
  try { action(); } catch (const std::runtime_error &) {return;}
  throw std::runtime_error("Expected restore refusal");
}
int main(int argc, char **argv) {
  try {
    js::check(argc == 3 && sodium_init() >= 0);
    const bool first = std::string(argv[1]) == "interrupt";
    js::check(first || std::string(argv[1]) == "retry");
    const fs::path root(argv[2]), cache = root / "picker", vault = root / "vault", archive = root / "backup";
    const std::string imageA = std::string("\xff\xd8\xff", 3) + std::string(90000, 'z');
    const std::string imageB = std::string("\x89PNG\r\n\x1a\n", 8) + "second synthetic photo";
    const std::string leafA = "11111111-1111-4111-a111-111111111111.jpg", leafB = "22222222-2222-4222-a222-222222222222.png";
    const std::string key(64, 'a'), code(32, 'b');
    auto source = [](const std::string &leaf, const std::string &image) {
      js::Hash hash;
      hash.update(reinterpret_cast<const unsigned char *>(image.data()), image.size());
      return js::Source{leaf, hash.finish(), static_cast<long long>(image.size())};
    };
    const auto a = source(leafA, imageA), b = source(leafB, imageB);
    const auto row = [](const js::Source &photo, const std::string &leaf) {
      return std::to_string(photo.length) + "\t" + photo.hash + "\t" + leaf;
    };
    const auto both = row(a,leafA) + "\n" + row(b,leafB);
    if (first) {
      js::check(fs::is_empty(root) && fs::create_directory(cache) && fs::create_directory(vault));
      std::ofstream(cache / leafA, std::ios::binary) << imageA;
      std::ofstream(cache / leafB, std::ios::binary) << imageB;
      js::saveDocument(archive.c_str(), code, "{\"name\":\"portable media fixture\"}", {a,b}, cache.c_str(), "");
      fs::remove(cache / leafA);
      fs::remove(cache / leafB);
    }
    auto &cursor = js::localRestoreCursor();
    auto open = [&] {
      const auto result = cursor.preview(archive.c_str(), code);
      const std::string prefix = "\"mediaRestoreToken\":\"";
      const auto offset = result.find(prefix);
      js::check(offset != std::string::npos && result.find("\"restoreToken\"") == std::string::npos);
      return result.substr(offset + prefix.size(), 32);
    };
    auto restore = [&](const std::string &rows, const std::string &secret) {
      cursor.restoreMedia(open(), vault.c_str(), secret, rows);
    };
    if (first) {
      const auto token = open();
      rejects([&] { cursor.next(token, false); });
      cursor.next(token, true);
      rejects([&] {cursor.restoreMedia(token, vault.c_str(), key, both);});
      // Fail on the second photo after the first encrypted file is durable.
      rejects([&] {restore(row(a,leafA) + "\n" + row(b,leafA), key);});
      js::check(!fs::exists(vault / (leafB + ".enc")) && fs::is_empty(cache));
      const auto encrypted = contents(vault / (leafA + ".enc"));
      js::check(encrypted.size() > imageA.size() && encrypted.find(imageA) == std::string::npos);
      std::ofstream(root / "expected-ciphertext", std::ios::binary) << encrypted;
      std::ofstream(vault / journal_media::pendingRestorePhoto, std::ios::binary) << encrypted.substr(0, 32);
      return 0;
    }
    rejects([&] { restore(both, std::string(64, 'f')); });
    restore(row(a,leafA) + "\n" + row(b,"-"), key);
    js::check(!fs::exists(vault / (leafB + ".enc")));
    restore(both, key);
    restore(both, key);
    js::check(contents(vault / (leafA + ".enc")) == contents(root / "expected-ciphertext"));
    js::check(fs::is_empty(cache) && std::distance(fs::directory_iterator(vault), fs::directory_iterator{}) == 2);
    for (auto &leaf : {leafA,leafB}) journal_media::accessPhoto(vault.c_str(), cache.c_str(), "", leaf, key, false);
    js::check(contents(cache / leafA) == imageA && contents(cache / leafB) == imageB);
    std::cout << "Archive-only photos restored after restart; encrypted copies and displayed bytes verified\n";
  } catch (const std::exception &e) { std::cerr << e.what() << '\n'; return 1; }
}
