#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(JournalStoreSubscription, NSObject)
RCT_EXTERN_METHOD(currentProduct:(NSArray<NSString *> *)identifiers
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
@end
