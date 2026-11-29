// Reads test input from stdin to keep recovery codes out of process arguments.
// Each invocation is independent; the only shared inputs are ciphertext and code.
#include "../native/journal-archive/CloudPractice.hpp"
#include "../native/journal-archive/SyntheticFilePhoto.hpp"
#include <iostream>
#include <filesystem>

int main(int argc, char **argv) {
  std::string code, bytes;
  if (argc != 2 && argc != 3) return 2;
  if (std::string(argv[1]) != "vault-photo" && !std::getline(std::cin, code)) return 2;
  try {
    if (std::string(argv[1]) == "vault-photo" && argc == 3) {
      using namespace journal_vault_recovery;
      requireRecovery(sodium_init() >= 0);
      VaultIdentity identity{{1}, {2}, 1};
      SecretKey vault, recovery;
      randombytes_buf(vault.bytes.data(), vault.bytes.size());
      randombytes_buf(recovery.bytes.data(), recovery.bytes.size());
      const auto envelope = wrap(identity, vault, recovery);
      auto snapshot = encodeHex(Uuid{3});
      const auto useVault = [&](const std::string &id, const std::string &secret, const std::string &ciphertext) {
        return journal_cloud_practice::vaultSnapshot(encodeHex(identity.owner), encodeHex(identity.vault), secret,
          encodeHex(envelope), id, ciphertext, argv[2], ciphertext.empty());
      };
      const auto secret = encodeHex(recovery.bytes);
      const auto prepared = useVault(snapshot, secret, "");
      const std::string field = "\"ciphertext\":\"";
      const auto start = prepared.find(field);
      requireRecovery(start != std::string::npos);
      const auto body = start + field.size();
      const auto ciphertext = prepared.substr(body, prepared.find('"', body) - body);
      const auto document = useVault(snapshot, secret, ciphertext);
      requireRecovery(document.find("\"photo\":{") != std::string::npos);
      for (const auto &invalid : {std::make_pair(encodeHex(Uuid{4}), secret),
                                  std::make_pair(snapshot, std::string(64, '0'))}) {
        bool rejected = false;
        try { useVault(invalid.first, invalid.second, ciphertext); }
        catch (const std::exception &) { rejected = true; }
        requireRecovery(rejected);
      }
      namespace fs = std::filesystem;
      const auto sender = fs::path(argv[2]) / "sender", receiver = fs::path(argv[2]) / "receiver";
      fs::create_directories(sender);
      fs::create_directories(receiver);
      const std::string photoName = "550e8400-e29b-41d4-a716-446655440000.png";
      const auto image = journal_photo_fixture::png(false);
      journal_snapshot::Hash hash;
      hash.update(reinterpret_cast<const unsigned char *>(image.data()), image.size());
      const auto digest = hash.finish();
      const std::string manifest = u8R"({"title":"Sunday reflection 🙏","attachment":"photos/1.png"})";
      journal_fixture::writeArchive((sender / photoName).string(), {image.begin(), image.end()});
      auto scoped = [&](const std::string &id, auto operation) {
        return journal_cloud_snapshot::withArchiveCode(encodeHex(identity.owner), encodeHex(identity.vault),
          secret, encodeHex(envelope), id, operation);
      };
      // Authorize this installation once using recovery, then stage using its
      // independent device secret. The receiver below has only the recovery kit.
      const auto credential = wrapPracticeVaultForDevice(encodeHex(identity.owner), encodeHex(identity.vault),
        secret, encodeHex(envelope));
      requireRecovery(credential.at(64) == ':' && credential.substr(0, 64) != secret);
      SecretKey installationKey, unlockedVault;
      decodeHex(credential.substr(0, 64), installationKey.bytes);
      Envelope localEnvelope{};
      decodeHex(credential.substr(65), localEnvelope);
      requireRecovery(!unwrap(identity, localEnvelope.data(), localEnvelope.size(), recovery, unlockedVault));
      const fs::path staged = journal_cloud_snapshot::withArchiveCode(encodeHex(identity.owner),
        encodeHex(identity.vault), encodeHex(installationKey.bytes), encodeHex(localEnvelope),
        snapshot, [&](const std::string &key) {
          return journal_cloud_snapshot::stage(sender.string(), key, manifest,
            {{photoName, digest, static_cast<long long>(image.size())}}, "");
        });
      fs::remove(sender / photoName);
      const auto payload = journal_cloud_snapshot::encodePracticeFile(sender.string(), staged.filename().string());
      fs::remove(staged);
      const auto downloaded = receiver / journal_cloud_snapshot::stagePracticeDownload(receiver.string(), payload);
      const auto localMedia = receiver / "managed-photos";
      fs::create_directory(localMedia);
      SecretKey deviceKey;
      randombytes_buf(deviceKey.bytes.data(), deviceKey.bytes.size());
      const auto deviceKeyHex = encodeHex(deviceKey.bytes);
      // A valid new recovery kit for a fresh vault must not open the old photo.
      VaultIdentity freshIdentity = identity;
      randombytes_buf(freshIdentity.vault.data(), freshIdentity.vault.size());
      SecretKey freshVault, freshRecovery;
      randombytes_buf(freshVault.bytes.data(), freshVault.bytes.size());
      randombytes_buf(freshRecovery.bytes.data(), freshRecovery.bytes.size());
      const auto freshEnvelope = wrap(freshIdentity, freshVault, freshRecovery);
      journal_cloud_snapshot::withArchiveCode(encodeHex(freshIdentity.owner), encodeHex(freshIdentity.vault),
        encodeHex(freshRecovery.bytes), encodeHex(freshEnvelope), snapshot, [&](const std::string &key) {
          bool rejected = false;
          try { journal_cloud_snapshot::preview(receiver.string(), downloaded.filename().string(), key); }
          catch (const std::exception &) { rejected = true; }
          requireRecovery(rejected);
          return std::string{};
        });
      scoped(snapshot, [&](const std::string &key) {
        const auto opened = journal_cloud_snapshot::preview(receiver.string(), downloaded.filename().string(), key);
        requireRecovery(opened.substr(opened.find('\n') + 1) == manifest);
        std::string restored;
        journal_snapshot::readDocument(downloaded.c_str(), key,
          [&](const unsigned char *bytes, size_t size) { restored.append(reinterpret_cast<const char *>(bytes), size); },
          [&](long long length, const std::string &actual) {
            requireRecovery(length == static_cast<long long>(image.size()) && actual == digest);
          });
        requireRecovery(restored == image);
        auto &cursor = journal_snapshot::localRestoreCursor();
        const auto review = cursor.preview(downloaded.c_str(), key);
        const std::string marker = "\"mediaRestoreToken\":\"";
        const auto offset = review.find(marker);
        requireRecovery(offset < review.find('\n'));
        const auto token = review.substr(offset + marker.size(), 32);
        cursor.restoreMedia(token, localMedia.c_str(), deviceKeyHex,
          std::to_string(image.size()) + "\t" + digest + "\t" + photoName);
        return opened;
      });
      fs::resize_file(downloaded, fs::file_size(downloaded) - 1);
      bool truncatedRejected = false;
      try { scoped(snapshot, [&](const std::string &key) {
        return journal_cloud_snapshot::preview(receiver.string(), downloaded.filename().string(), key);
      }); } catch (const std::exception &) { truncatedRejected = true; }
      requireRecovery(truncatedRejected);
      fs::remove(downloaded);
      journal_attachment::Descriptor localFile(open((localMedia / (photoName + ".enc")).c_str(), O_RDONLY | O_NOFOLLOW));
      requireRecovery(localFile.fd >= 0);
      const auto localPhoto = journal_media::readPhoto(localFile.fd, photoName, journal_media::photoKey(deviceKeyHex));
      requireRecovery(localPhoto.size() == image.size() && !memcmp(localPhoto.data(), image.data(), image.size()));
      std::cout << "Vault snapshot binding, recovery and offline managed photo read passed.\n";
    } else if (std::string(argv[1]) == "prepare") {
      std::cout << journal_cloud_practice::prepare(code, argc == 3 ? argv[2] : "");
    } else if (std::string(argv[1]) == "recover" && std::getline(std::cin, bytes)) {
      std::cout << journal_cloud_practice::recover(code, bytes);
    } else return 2;
  } catch (const std::exception &) { return 1; }
}
