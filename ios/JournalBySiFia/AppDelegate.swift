import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import GoogleSignIn
import UserNotifications

@main
class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // Enable console logging in debug builds
    #if DEBUG
    RCTSetLogThreshold(.info)
    RCTSetLogFunction { level, source, fileName, lineNumber, message in
      let levelString: String
      switch level {
      case .fatal: levelString = "Fatal"
      case .error: levelString = "Error"
      case .warning: levelString = "Warning"
      case .info: levelString = "Info"
      case .trace: levelString = "Trace"
      @unknown default: levelString = "Unknown"
      }
      if let message = message {
        print("ReactNative: \(levelString) - \(message)")
      } else {
        print("ReactNative: \(levelString) - No message")
      }
    }
    #endif
    
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    JournalRegisterBackgroundBackup { [weak factory] run, key in
      factory?.rootViewFactory.view(withModuleName: "JournalBackupTask",
                                    initialProperties: ["run": run, "keyId": key])
    }

    // Register as the notification delegate only. Permission is requested later
    // from the onboarding notification setup screen.
    UNUserNotificationCenter.current().delegate = self

    return true
  }

  func startReactNative(
    in window: UIWindow,
    launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) {
    self.window = window
    reactNativeFactory?.startReactNative(
      withModuleName: "JournalBySiFia",
      in: window,
      launchOptions: launchOptions
    )
  }

  // Called when APNs successfully registers the device
  func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    let tokenParts = deviceToken.map { data in String(format: "%02.2hhx", data) }
    let token = tokenParts.joined()
    print("✅ Device Token: \(token)")
    
    // Send token to React Native via bridge
    RCTPushNotificationBridge.shared?.didRegisterForRemoteNotifications(withDeviceToken: token)
    
    // Also post to NotificationCenter for legacy support
    NotificationCenter.default.post(
      name: NSNotification.Name("RemoteNotificationDeviceToken"),
      object: nil,
      userInfo: ["deviceToken": token]
    )
  }

  // Called when APNs fails to register the device
  func application(
    _ application: UIApplication,
    didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    print("❌ Failed to register for remote notifications: \(error.localizedDescription)")
    
    // Send error to React Native via bridge
    RCTPushNotificationBridge.shared?.didFailToRegisterForRemoteNotifications(withError: error.localizedDescription)
  }

  // MARK: - UNUserNotificationCenterDelegate
  
  // Handle notification when app is in foreground
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    print("📬 Received notification in foreground: \(notification.request.content.title)")
    
    // Send to React Native
    var userInfo = notification.request.content.userInfo
    userInfo["userInteraction"] = false
    userInfo["foreground"] = true
    RCTPushNotificationBridge.shared?.didReceiveRemoteNotification(userInfo)
    
    // Show notification even when app is in foreground
    if #available(iOS 14.0, *) {
      completionHandler([.banner, .sound, .badge])
    } else {
      completionHandler([.alert, .sound, .badge])
    }
  }

  // Handle notification tap
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let userInfo = response.notification.request.content.userInfo
    print("📱 User tapped notification: \(userInfo)")
    
    // Send to React Native via bridge
    var tappedUserInfo = userInfo
    tappedUserInfo["userInteraction"] = true
    tappedUserInfo["foreground"] = false
    RCTPushNotificationBridge.shared?.didReceiveRemoteNotification(tappedUserInfo)
    
    // Also send via NotificationCenter for legacy support
    NotificationCenter.default.post(
      name: NSNotification.Name("RemoteNotificationTapped"),
      object: nil,
      userInfo: userInfo
    )
    
    completionHandler()
  }

  // Handle Google Sign-In redirect URLs and deep links (widget/notification taps)
  func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey : Any] = [:]
  ) -> Bool {
    handleOpenURL(app, url: url, options: options)
  }

  func handleOpenURL(
    _ app: UIApplication,
    url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    // Let Google Sign-In handle the URL first
    if GIDSignIn.sharedInstance.handle(url) {
      return true
    }
    // Forward sifia:// and other links to React Native's Linking module so
    // widget taps (sifia://morning/...) reach notificationDeepLinkService.
    if RCTLinkingManager.application(app, open: url, options: options) {
      return true
    }
    return false
  }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate else {
      return
    }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    appDelegate.startReactNative(in: window)
    window.makeKeyAndVisible()
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    guard let context = URLContexts.first,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate else {
      return
    }

    let options: [UIApplication.OpenURLOptionsKey: Any] = [
      .sourceApplication: context.options.sourceApplication as Any,
      .annotation: context.options.annotation as Any,
      .openInPlace: context.options.openInPlace
    ]
    _ = appDelegate.handleOpenURL(UIApplication.shared, url: context.url, options: options)
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func sourceURL(for bridge: RCTBridge) -> URL? {
    #if DEBUG
    // For development, use the packager server
    guard let url = RCTBundleURLProvider.sharedSettings()
      .jsBundleURL(forBundleRoot: "index", fallbackExtension: nil) else {
      fatalError("Could not find JS bundle. Is Metro running?")
    }
    print("Using bundle URL: \(url.absoluteString)")
    return url
    #else
    // For production, use the local bundle
    let url = Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    print("Using local bundle URL: \(url?.absoluteString ?? "nil")")
    return url
    #endif
  }

  @objc
  override func bundleURL() -> URL? {
    #if DEBUG
    let url = RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    print("Bundle URL: \(url?.absoluteString ?? "nil")")
    return url
    #else
    let url = Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    print("Bundle URL: \(url?.absoluteString ?? "nil")")
    return url
    #endif
  }
}
