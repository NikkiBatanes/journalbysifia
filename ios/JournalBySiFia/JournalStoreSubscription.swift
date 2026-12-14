import Foundation
import StoreKit

@objc(JournalStoreSubscription)
final class JournalStoreSubscription: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc(currentProduct:resolver:rejecter:)
  func currentProduct(_ identifiers: [String], resolver resolve: @escaping RCTPromiseResolveBlock,
                      rejecter reject: @escaping RCTPromiseRejectBlock) {
    Task {
      let products = Set(identifiers)
      var current: StoreKit.Transaction?
      var verificationFailed = false
      for await result in StoreKit.Transaction.currentEntitlements {
        switch result {
        case .verified(let transaction):
          guard products.contains(transaction.productID), transaction.productType == .autoRenewable,
                transaction.revocationDate == nil, !transaction.isUpgraded else { continue }
          if current == nil || transaction.purchaseDate > current!.purchaseDate {
            current = transaction
          }
        case .unverified(let transaction, _):
          if products.contains(transaction.productID) { verificationFailed = true }
        }
      }
      if let current {
        resolve(current.productID)
      } else if verificationFailed {
        reject("STORE_VERIFICATION", "The App Store subscription could not be verified.", nil)
      } else {
        resolve(nil)
      }
    }
  }
}
