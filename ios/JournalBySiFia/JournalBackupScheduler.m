@import BackgroundTasks;
#import <React/RCTEventEmitter.h>
#import <UIKit/UIKit.h>

static NSString *const taskIdentifier = @"app.journal.sifia.backup";
static NSString *const scheduleKey = @"JournalSubscriberBackupSchedule";

// All scheduling and task state lives on the main queue.
static UIView *(^launchRunner)(NSString *, NSString *);
static BGTask *currentTask;
static NSString *currentRun;
static UIView *runnerView;
static __weak RCTEventEmitter *observer;

static BOOL submitBackup(void) {
  if (UIApplication.sharedApplication.backgroundRefreshStatus != UIBackgroundRefreshStatusAvailable) return NO;
  BGAppRefreshTaskRequest *request = [[BGAppRefreshTaskRequest alloc] initWithIdentifier:taskIdentifier];
  request.earliestBeginDate = [NSDate dateWithTimeIntervalSinceNow:3600];
  return [BGTaskScheduler.sharedScheduler submitTaskRequest:request error:nil];
}

static void endBackup(NSString *run, BOOL success, BOOL interrupted) {
  if (![currentRun isEqualToString:run]) return;
  BGTask *task = currentTask;
  currentRun = nil;
  currentTask = nil;
  if (interrupted) [observer sendEventWithName:@"journalBackgroundBackupStopped" body:run];
  runnerView = nil;
  [task setTaskCompletedWithSuccess:success];
}

void JournalRegisterBackgroundBackup(UIView *(^launcher)(NSString *, NSString *)) {
  launchRunner = [launcher copy];
  [BGTaskScheduler.sharedScheduler registerForTaskWithIdentifier:taskIdentifier usingQueue:dispatch_get_main_queue()
    launchHandler:^(__kindof BGTask *task) {
      NSString *key = [NSUserDefaults.standardUserDefaults stringForKey:scheduleKey];
      if (!key) { [task setTaskCompletedWithSuccess:YES]; return; }
      submitBackup();
      if (currentTask || !UIApplication.sharedApplication.protectedDataAvailable) {
        [task setTaskCompletedWithSuccess:NO];
        return;
      }
      NSString *run = NSUUID.UUID.UUIDString;
      currentTask = task;
      currentRun = run;
      task.expirationHandler = ^{
        dispatch_async(dispatch_get_main_queue(), ^{ endBackup(run, NO, YES); });
      };
      runnerView = launchRunner(run, key);
      if (!runnerView) endBackup(run, NO, NO);
    }];
}

@interface JournalBackupScheduler : RCTEventEmitter
@end

@implementation JournalBackupScheduler
RCT_EXPORT_MODULE()
+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
- (NSArray<NSString *> *)supportedEvents { return @[@"journalBackgroundBackupStopped"]; }
- (void)startObserving { observer = self; }
- (void)stopObserving { if (observer == self) observer = nil; }

RCT_EXPORT_METHOD(schedule:(NSString *)key resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
  NSString *previous = [defaults stringForKey:scheduleKey];
  [defaults setObject:key forKey:scheduleKey];
  if (![key isEqualToString:previous]) {
    endBackup(currentRun, NO, YES);
    resolve(@(submitBackup()));
    return;
  }
  if (UIApplication.sharedApplication.backgroundRefreshStatus != UIBackgroundRefreshStatusAvailable) { resolve(@NO); return; }
  [BGTaskScheduler.sharedScheduler getPendingTaskRequestsWithCompletionHandler:^(NSArray<BGTaskRequest *> *requests) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (![[defaults stringForKey:scheduleKey] isEqualToString:key]) { resolve(@NO); return; }
      for (BGTaskRequest *request in requests) {
        if ([request.identifier isEqualToString:taskIdentifier]) { resolve(@YES); return; }
      }
      resolve(@(submitBackup()));
    });
  }];
}

RCT_EXPORT_METHOD(cancel:(NSString *)key) {
  if (![[NSUserDefaults.standardUserDefaults stringForKey:scheduleKey] isEqualToString:key]) return;
  [NSUserDefaults.standardUserDefaults removeObjectForKey:scheduleKey];
  [BGTaskScheduler.sharedScheduler cancelTaskRequestWithIdentifier:taskIdentifier];
  endBackup(currentRun, NO, YES);
}
RCT_EXPORT_METHOD(isRunning:(NSString *)run resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  resolve(@([currentRun isEqualToString:run]));
}
RCT_EXPORT_METHOD(finish:(NSString *)run success:(BOOL)success) { endBackup(run, success, NO); }
@end
