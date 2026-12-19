import Foundation
import Tauri
import WebKit

#if canImport(UIKit)
import UIKit
#endif

#if canImport(CoreHaptics)
import CoreHaptics
#endif

final class TriggerHapticArgs: Decodable {
  let kind: String
}

final class SetImmersiveArgs: Decodable {
  let enabled: Bool
}

@objc public class HapticsPlugin: Plugin {
  private weak var webViewRef: WKWebView?

  #if os(iOS)
  private var hapticEngine: CHHapticEngine?
  private var engineStopped = true
  #endif

  override public func load(webview: WKWebView) {
    // Do NOT mutate webview.configuration post-init (autoplay muted playsinline is handled in HTML).
    self.webViewRef = webview
    #if os(iOS)
    _ = ensureEngine()
    #endif
  }

  @objc public func triggerHaptic(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(TriggerHapticArgs.self)
    #if os(iOS)
    let normalized = Self.normalizeKind(args.kind)
    DispatchQueue.main.async { [weak self] in
      self?.playHaptic(kind: normalized)
    }
    #endif
    invoke.resolve()
  }

  @objc public func setImmersive(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SetImmersiveArgs.self)
    #if os(iOS)
    DispatchQueue.main.async { [weak self] in
      guard let self = self else { return }
      if let webview = self.webViewRef {
        webview.scrollView.contentInsetAdjustmentBehavior = args.enabled ? .never : .automatic
      }
      if let rootVC = Self.activeRootViewController() {
        rootVC.setNeedsStatusBarAppearanceUpdate()
        if #available(iOS 11.0, *) {
          rootVC.setNeedsUpdateOfHomeIndicatorAutoHidden()
        }
      }
    }
    #endif
    invoke.resolve()
  }

  #if os(iOS)
  private enum HapticKind {
    case rightClick
    case loupeActivate
    case modeSwitch
    case keyTap
  }

  private static func normalizeKind(_ raw: String) -> HapticKind {
    switch raw.lowercased() {
    case "right_click", "rightclick":
      return .rightClick
    case "loupe_activate", "loupeactivate":
      return .loupeActivate
    case "mode_switch", "modeswitch":
      return .modeSwitch
    case "key_tap", "keytap":
      return .keyTap
    default:
      return .keyTap
    }
  }

  private func ensureEngine() -> CHHapticEngine? {
    guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else {
      return nil
    }
    if let existing = hapticEngine {
      if engineStopped {
        do {
          try existing.start()
          engineStopped = false
        } catch {
          hapticEngine = nil
        }
      }
      if let ready = hapticEngine {
        return ready
      }
    }

    do {
      let engine = try CHHapticEngine()
      engine.isAutoShutdownEnabled = true
      engine.stoppedHandler = { [weak self] _ in
        self?.engineStopped = true
      }
      engine.resetHandler = { [weak self] in
        guard let self = self else { return }
        self.engineStopped = true
        do {
          try self.hapticEngine?.start()
          self.engineStopped = false
        } catch {
          self.hapticEngine = nil
        }
      }
      try engine.start()
      engineStopped = false
      hapticEngine = engine
      return engine
    } catch {
      hapticEngine = nil
      engineStopped = true
      return nil
    }
  }

  private func playHaptic(kind: HapticKind) {
    let params: (intensity: Float, sharpness: Float, fallback: UIImpactFeedbackGenerator.FeedbackStyle)
    switch kind {
    case .rightClick:
      params = (0.85, 0.55, .medium)
    case .loupeActivate:
      params = (0.45, 0.7, .light)
    case .modeSwitch, .keyTap:
      params = (0.3, 0.5, .light)
    }

    if let engine = ensureEngine() {
      do {
        let intensityParam = CHHapticEventParameter(
          parameterID: .hapticIntensity,
          value: params.intensity
        )
        let sharpnessParam = CHHapticEventParameter(
          parameterID: .hapticSharpness,
          value: params.sharpness
        )
        let event = CHHapticEvent(
          eventType: .hapticTransient,
          parameters: [intensityParam, sharpnessParam],
          relativeTime: 0
        )
        let pattern = try CHHapticPattern(events: [event], parameters: [])
        let player = try engine.makePlayer(with: pattern)
        try player.start(atTime: CHHapticTimeImmediate)
        return
      } catch {
        engineStopped = true
      }
    }

    let generator = UIImpactFeedbackGenerator(style: params.fallback)
    generator.prepare()
    generator.impactOccurred()
  }

  private static func activeRootViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
    for scene in scenes {
      if let window = scene.windows.first(where: { $0.isKeyWindow }) ?? scene.windows.first {
        return window.rootViewController
      }
    }
    return UIApplication.shared.windows.first(where: { $0.isKeyWindow })?.rootViewController
  }
  #endif
}

@_cdecl("init_plugin_tailremote_haptics")
func initPlugin() -> Plugin {
  return HapticsPlugin()
}
