// Host QA. Run in a new private scratch directory. Only generated test content is used.
#include "../native/journal-archive/SyntheticFilePhoto.hpp"
#include "../native/journal-archive/CloudPractice.hpp"
#include <iostream>

int main(int argc, char **argv) {
  std::string code;
  if (argc != 2 || !std::getline(std::cin, code)) return 2;
  try {
    using journal_fixture::require;
    require(sodium_init() >= 0);
    const auto image = journal_photo_fixture::png(false);
    const auto data = reinterpret_cast<const unsigned char *>(image.data());
    journal_snapshot::Hash hash;
    hash.update(data, image.size());
    const auto digest = hash.finish();
    const std::string operation = argv[1];
    const bool newer = operation == "prepare-newer";
    auto manifest = journal_fixture::manifest(newer ? "later-photo" : "large-photo", true, image.size(), digest);
    if (newer) {
      const std::string olderId = "11782d26-36db-4cb1-ac77-45c3bcff9f09";
      manifest.replace(manifest.find(olderId), olderId.size(), "11782d26-36db-4cb1-ac77-45c3bcff9f10");
    }
    const std::string source = "practice-5cfd383d-e421-485d-b574-1ff3e627787e.png";
    const auto size = static_cast<long long>(image.size());
    if (operation == "prepare" || newer) {
      const auto imageFile = std::unique_ptr<FILE, decltype(&fclose)>(fopen(source.c_str(), "wbx"), fclose);
      require(imageFile && fwrite(data, 1, size, imageFile.get()) == image.size() && fflush(imageFile.get()) == 0);
      std::unique_ptr<FILE, decltype(&fclose)> archive(fopen("photo.journalbackup", "wbx"), fclose);
      require(bool(archive));
      journal_snapshot::write(archive.get(), code, manifest, {{source, digest, size}}, ".", "practice-");
      require(fclose(archive.release()) == 0 && unlink(source.c_str()) == 0);
    } else if (operation == "recover") {
      size_t offset = 0, photos = 0;
      const auto document = journal_snapshot::readDocument("received.journalbackup", code,
        [&](const unsigned char *chunk, size_t length) {
          require(length <= image.size() - offset && memcmp(data + offset, chunk, length) == 0);
          offset += length;
        }, [&](long long bytes, const std::string &actual) {
          require(bytes == size && actual == digest);
          ++photos;
        });
      require(document.substr(document.find('\n') + 1) == manifest && photos == 1 && offset == image.size());
      // Exercise the same pinned manifest and cursor used by both mobile bridges.
      auto &cursor = journal_snapshot::localRestoreCursor();
      const auto preview = cursor.preview("received.journalbackup", code, true);
      const std::string field = "\"restoreToken\":\"";
      const auto position = preview.find(field);
      require(position < preview.find('\n'));
      const auto token = preview.substr(position + field.size(), 32);
      size_t streamed = 0;
      while (streamed < image.size()) {
        const auto frame = cursor.next(token, false);
        std::vector<unsigned char> chunk(journal_snapshot::maxChunk);
        size_t length = 0;
        require(sodium_base642bin(chunk.data(), chunk.size(), frame.data(), frame.size(), nullptr,
          &length, nullptr, sodium_base64_VARIANT_ORIGINAL) == 0 && length > 0 &&
          length <= image.size() - streamed && memcmp(chunk.data(), data + streamed, length) == 0);
        streamed += length;
      }
      require(cursor.next(token, false) == "end:" + std::to_string(size) + ":" + digest);
      require(cursor.next(token, false) == "final");
      std::cout << "Restored one entry and " << offset << " matching PNG bytes.\n";
    } else return 2;
  } catch (const std::exception &) { return 1; }
}
