import Foundation
import Tauri
import WebKit

#if canImport(UIKit)
import UIKit
#endif

#if canImport(CoreHaptics)
import CoreHaptics
#endif

#if os(iOS) && canImport(AVFoundation)
import AVFoundation
#endif

#if os(iOS) && canImport(CoreImage)
import CoreImage
#endif

final class TriggerHapticArgs: Decodable {
  let kind: String
}

final class SetImmersiveArgs: Decodable {
  let enabled: Bool
}

private struct ScanQrResultPayload: Encodable {
  let supported: Bool
  let cancelled: Bool
  let text: String?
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

  @objc public func scanQr(_ invoke: Invoke) {
    #if os(iOS) && canImport(AVFoundation)
    DispatchQueue.main.async { [weak self] in
      guard let presenter = Self.topViewController() else {
        invoke.resolve(ScanQrResultPayload(supported: false, cancelled: false, text: nil))
        return
      }

      let scanner = QrScannerViewController { [weak self] cancelled, scannedText in
        if !cancelled, scannedText != nil {
          self?.playHaptic(kind: .loupeActivate)
        }
        invoke.resolve(ScanQrResultPayload(supported: true, cancelled: cancelled, text: scannedText))
      }
      scanner.modalPresentationStyle = .fullScreen
      presenter.present(scanner, animated: true, completion: nil)
    }
    #else
    invoke.resolve(ScanQrResultPayload(supported: false, cancelled: false, text: nil))
    #endif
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

  private static func topViewController() -> UIViewController? {
    var current = activeRootViewController()
    while let presented = current?.presentedViewController {
      current = presented
    }
    return current
  }
  #endif
}

#if os(iOS) && canImport(AVFoundation)
private final class QrScannerViewController: UIViewController,
  AVCaptureMetadataOutputObjectsDelegate,
  UIImagePickerControllerDelegate,
  UINavigationControllerDelegate,
  UIAdaptivePresentationControllerDelegate
{
  private let onFinish: (Bool, String?) -> Void
  private let sessionQueue = DispatchQueue(label: "com.tailremote.mobile.qr")
  private var captureSession: AVCaptureSession?
  private var previewLayer: AVCaptureVideoPreviewLayer?
  private var isCompleted = false

  private let statusLabel = UILabel()
  private let settingsButton = UIButton(type: .system)
  private let reticleView = UIView()

  init(onFinish: @escaping (Bool, String?) -> Void) {
    self.onFinish = onFinish
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    presentationController?.delegate = self
    setupOverlayUi()
    requestCameraAndStart()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    previewLayer?.frame = view.bounds
    if let connection = previewLayer?.connection, connection.isVideoOrientationSupported {
      connection.videoOrientation = currentVideoOrientation()
    }
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    stopCaptureSession()
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    complete(cancelled: true, text: nil, dismissSelf: false)
  }

  private func setupOverlayUi() {
    let headerLabel = UILabel()
    headerLabel.translatesAutoresizingMaskIntoConstraints = false
    headerLabel.text = "Quét mã QR TailRemote"
    headerLabel.textColor = .white
    headerLabel.font = UIFont.systemFont(ofSize: 18, weight: .semibold)
    headerLabel.textAlignment = .center
    view.addSubview(headerLabel)

    reticleView.translatesAutoresizingMaskIntoConstraints = false
    reticleView.backgroundColor = .clear
    reticleView.layer.borderColor = UIColor.systemBlue.cgColor
    reticleView.layer.borderWidth = 3
    reticleView.layer.cornerRadius = 20
    reticleView.isUserInteractionEnabled = false
    view.addSubview(reticleView)

    statusLabel.translatesAutoresizingMaskIntoConstraints = false
    statusLabel.text = "Đưa camera vào mã QR trên ứng dụng TailRemote PC"
    statusLabel.textColor = UIColor(white: 0.92, alpha: 1.0)
    statusLabel.font = UIFont.systemFont(ofSize: 14, weight: .regular)
    statusLabel.textAlignment = .center
    statusLabel.numberOfLines = 0
    view.addSubview(statusLabel)

    settingsButton.translatesAutoresizingMaskIntoConstraints = false
    settingsButton.setTitle("Mở Cài đặt Camera", for: .normal)
    settingsButton.setTitleColor(.white, for: .normal)
    settingsButton.backgroundColor = UIColor.systemBlue
    settingsButton.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
    settingsButton.layer.cornerRadius = 12
    settingsButton.contentEdgeInsets = UIEdgeInsets(top: 10, left: 18, bottom: 10, right: 18)
    settingsButton.isHidden = true
    settingsButton.addTarget(self, action: #selector(openSettingsTapped), for: .touchUpInside)
    view.addSubview(settingsButton)

    let photoButton = UIButton(type: .system)
    photoButton.setTitle("Chọn ảnh QR", for: .normal)
    photoButton.setTitleColor(.white, for: .normal)
    photoButton.backgroundColor = UIColor(white: 1.0, alpha: 0.16)
    photoButton.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
    photoButton.layer.cornerRadius = 12
    photoButton.contentEdgeInsets = UIEdgeInsets(top: 12, left: 18, bottom: 12, right: 18)
    photoButton.addTarget(self, action: #selector(pickPhotoTapped), for: .touchUpInside)

    let closeButton = UIButton(type: .system)
    closeButton.setTitle("Đóng", for: .normal)
    closeButton.setTitleColor(.white, for: .normal)
    closeButton.backgroundColor = UIColor(white: 1.0, alpha: 0.14)
    closeButton.titleLabel?.font = UIFont.systemFont(ofSize: 15, weight: .semibold)
    closeButton.layer.cornerRadius = 12
    closeButton.contentEdgeInsets = UIEdgeInsets(top: 12, left: 20, bottom: 12, right: 20)
    closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)

    let bottomStack = UIStackView(arrangedSubviews: [photoButton, closeButton])
    bottomStack.translatesAutoresizingMaskIntoConstraints = false
    bottomStack.axis = .horizontal
    bottomStack.spacing = 12
    bottomStack.distribution = .fillEqually
    view.addSubview(bottomStack)

    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      headerLabel.topAnchor.constraint(equalTo: safe.topAnchor, constant: 18),
      headerLabel.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 20),
      headerLabel.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -20),

      reticleView.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      reticleView.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -24),
      reticleView.widthAnchor.constraint(equalToConstant: 248),
      reticleView.heightAnchor.constraint(equalToConstant: 248),

      statusLabel.topAnchor.constraint(equalTo: reticleView.bottomAnchor, constant: 20),
      statusLabel.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 24),
      statusLabel.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -24),

      settingsButton.topAnchor.constraint(equalTo: statusLabel.bottomAnchor, constant: 14),
      settingsButton.centerXAnchor.constraint(equalTo: view.centerXAnchor),

      bottomStack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 20),
      bottomStack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -20),
      bottomStack.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -22),
      bottomStack.heightAnchor.constraint(equalToConstant: 48),
    ])
  }

  private func requestCameraAndStart() {
    let status = AVCaptureDevice.authorizationStatus(for: .video)
    switch status {
    case .authorized:
      startCaptureSession()
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
        DispatchQueue.main.async {
          if granted {
            self?.startCaptureSession()
          } else {
            self?.showCameraUnavailable(
              message: "Chưa cấp quyền Camera. Hãy mở Cài đặt hoặc bấm \"Chọn ảnh QR\" từ thư viện.",
              showSettings: true
            )
          }
        }
      }
    case .denied, .restricted:
      showCameraUnavailable(
        message: "Chưa cấp quyền Camera. Hãy mở Cài đặt hoặc bấm \"Chọn ảnh QR\" từ thư viện.",
        showSettings: true
      )
    @unknown default:
      showCameraUnavailable(
        message: "Không thể mở camera. Bạn có thể bấm \"Chọn ảnh QR\" từ thư viện.",
        showSettings: false
      )
    }
  }

  private func showCameraUnavailable(message: String, showSettings: Bool) {
    statusLabel.text = message
    settingsButton.isHidden = !showSettings
    reticleView.layer.borderColor = UIColor.systemGray.cgColor
  }

  private func startCaptureSession() {
    sessionQueue.async { [weak self] in
      guard let self = self else { return }
      let session = AVCaptureSession()
      guard
        let videoDevice = AVCaptureDevice.default(for: .video),
        let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
        session.canAddInput(videoInput)
      else {
        DispatchQueue.main.async {
          self.showCameraUnavailable(
            message: "Thiết bị không có camera khả dụng. Bấm \"Chọn ảnh QR\" để đọc ảnh chụp mã QR.",
            showSettings: false
          )
        }
        return
      }

      session.beginConfiguration()
      session.addInput(videoInput)

      let metadataOutput = AVCaptureMetadataOutput()
      guard session.canAddOutput(metadataOutput) else {
        session.commitConfiguration()
        return
      }
      session.addOutput(metadataOutput)
      metadataOutput.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)
      if metadataOutput.availableMetadataObjectTypes.contains(.qr) {
        metadataOutput.metadataObjectTypes = [.qr]
      }
      session.commitConfiguration()

      self.captureSession = session
      DispatchQueue.main.async {
        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.frame = self.view.bounds
        preview.videoGravity = .resizeAspectFill
        if let connection = preview.connection, connection.isVideoOrientationSupported {
          connection.videoOrientation = self.currentVideoOrientation()
        }
        self.view.layer.insertSublayer(preview, at: 0)
        self.previewLayer = preview
      }
      session.startRunning()
    }
  }

  private func stopCaptureSession() {
    let session = captureSession
    captureSession = nil
    guard let session = session else { return }
    sessionQueue.async {
      if session.isRunning {
        session.stopRunning()
      }
    }
  }

  private func currentVideoOrientation() -> AVCaptureVideoOrientation {
    let orientation = view.window?.windowScene?.interfaceOrientation ?? .portrait
    switch orientation {
    case .landscapeLeft:
      return .landscapeLeft
    case .landscapeRight:
      return .landscapeRight
    case .portraitUpsideDown:
      return .portraitUpsideDown
    default:
      return .portrait
    }
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput,
    didOutput metadataObjects: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    guard !isCompleted else { return }
    for obj in metadataObjects {
      if let readable = obj as? AVMetadataMachineReadableCodeObject,
         let value = readable.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
         !value.isEmpty
      {
        complete(cancelled: false, text: value, dismissSelf: true)
        return
      }
    }
  }

  @objc private func closeTapped() {
    complete(cancelled: true, text: nil, dismissSelf: true)
  }

  @objc private func openSettingsTapped() {
    if let url = URL(string: UIApplication.openSettingsURLString) {
      UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }
  }

  @objc private func pickPhotoTapped() {
    guard UIImagePickerController.isSourceTypeAvailable(.photoLibrary) else {
      statusLabel.text = "Không thể mở thư viện ảnh trên thiết bị này."
      return
    }
    let picker = UIImagePickerController()
    picker.sourceType = .photoLibrary
    picker.delegate = self
    present(picker, animated: true, completion: nil)
  }

  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    picker.dismiss(animated: true, completion: nil)
  }

  func imagePickerController(
    _ picker: UIImagePickerController,
    didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
  ) {
    let pickedImage = (info[.editedImage] ?? info[.originalImage]) as? UIImage
    picker.dismiss(animated: true) { [weak self] in
      guard let self = self else { return }
      guard let image = pickedImage else {
        self.statusLabel.text = "Không đọc được ảnh đã chọn."
        return
      }
      if let qrText = Self.detectQr(in: image) {
        self.complete(cancelled: false, text: qrText, dismissSelf: true)
      } else {
        self.statusLabel.text = "Không tìm thấy mã QR trong ảnh đã chọn. Hãy thử ảnh rõ hơn."
      }
    }
  }

  private static func detectQr(in image: UIImage) -> String? {
    #if canImport(CoreImage)
    guard let ciImage = CIImage(image: image) ?? image.cgImage.map({ CIImage(cgImage: $0) }) else {
      return nil
    }
    let detector = CIDetector(
      ofType: CIDetectorTypeQRCode,
      context: nil,
      options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]
    )
    if let match = extractQrMessage(detector: detector, image: ciImage) {
      return match
    }
    if let invertFilter = CIFilter(name: "CIColorInvert") {
      invertFilter.setValue(ciImage, forKey: kCIInputImageKey)
      if let inverted = invertFilter.outputImage,
         let match = extractQrMessage(detector: detector, image: inverted)
      {
        return match
      }
    }
    #endif
    return nil
  }

  #if canImport(CoreImage)
  private static func extractQrMessage(detector: CIDetector?, image: CIImage) -> String? {
    guard let features = detector?.features(in: image) as? [CIQRCodeFeature] else {
      return nil
    }
    for feature in features {
      if let msg = feature.messageString?.trimmingCharacters(in: .whitespacesAndNewlines),
         !msg.isEmpty
      {
        return msg
      }
    }
    return nil
  }
  #endif

  private func complete(cancelled: Bool, text: String?, dismissSelf: Bool) {
    guard !isCompleted else { return }
    isCompleted = true
    stopCaptureSession()
    if dismissSelf {
      dismiss(animated: true) { [onFinish] in
        onFinish(cancelled, text)
      }
    } else {
      onFinish(cancelled, text)
    }
  }
}
#endif

@_cdecl("init_plugin_tailremote_haptics")
func initPlugin() -> Plugin {
  return HapticsPlugin()
}
