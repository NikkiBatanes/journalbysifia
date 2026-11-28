// Reads test input from stdin to keep recovery codes out of process arguments.
// Each invocation is independent; the only shared inputs are ciphertext and code.
#include "../native/journal-archive/CloudPractice.hpp"
#include <iostream>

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
      std::cout << "Vault photo recovery and snapshot binding passed.\n";
    } else if (std::string(argv[1]) == "prepare") {
      std::cout << journal_cloud_practice::prepare(code, argc == 3 ? argv[2] : "");
    } else if (std::string(argv[1]) == "recover" && std::getline(std::cin, bytes)) {
      std::cout << journal_cloud_practice::recover(code, bytes);
    } else return 2;
  } catch (const std::exception &) { return 1; }
}
