import Foundation
import CoreLocation

/// Shift-bound location tracking for iOS. Mirrors the Android
/// ShiftTrackingService: starts on shift check-in, stops on check-out, posts
/// batched fixes to the ERP's existing /locations/batch endpoint with the
/// session JWT. iOS relaunches the app in the background after termination
/// when location events arrive; AppDelegate re-arms the tracker if a shift
/// was still open, and check-out (or server 409) ends it.
@objc public class ShiftTracker: NSObject, CLLocationManagerDelegate {

    public static let shared = ShiftTracker()

    private let manager = CLLocationManager()
    private var pending: [[String: Any]] = []
    private var seq = 0
    private let iso = ISO8601DateFormatter()

    @objc public var isActive: Bool {
        UserDefaults.standard.bool(forKey: "hydor_shift_active")
    }

    override init() {
        super.init()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        manager.distanceFilter = 25
        manager.pausesLocationUpdatesAutomatically = false
        manager.allowsBackgroundLocationUpdates = true
    }

    @objc public func start() {
        UserDefaults.standard.set(true, forKey: "hydor_shift_active")
        manager.startUpdatingLocation()
    }

    @objc public func stop() {
        UserDefaults.standard.set(false, forKey: "hydor_shift_active")
        manager.stopUpdatingLocation()
        pending.removeAll()
    }

    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard isActive, let loc = locations.last else { return }
        let ud = UserDefaults.standard
        let session = ud.string(forKey: "hydor_shift_sessionId") ?? "shift"
        seq += 1
        var point: [String: Any] = [
            "id": "\(session):\(Int(loc.timestamp.timeIntervalSince1970 * 1000)):\(seq)",
            "latitude": loc.coordinate.latitude,
            "longitude": loc.coordinate.longitude,
            "recordedAt": iso.string(from: loc.timestamp),
        ]
        if loc.horizontalAccuracy >= 0 { point["accuracy"] = loc.horizontalAccuracy }
        if pending.count >= 60 { pending.removeFirst() }
        pending.append(point)
        flush()
    }

    private func flush() {
        let ud = UserDefaults.standard
        guard isActive, !pending.isEmpty,
              let base = ud.string(forKey: "hydor_shift_apiBase"), !base.isEmpty,
              let url = URL(string: base.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/locations/batch") else { return }
        let body = try? JSONSerialization.data(withJSONObject: ["points": pending], options: [])
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token = ud.string(forKey: "hydor_shift_token"), !token.isEmpty {
            req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        }
        req.httpBody = body
        URLSession.shared.dataTask(with: req) { [weak self] _, response, _ in
            guard let self = self else { return }
            if let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
                self.pending.removeAll()
            } else if let http = response as? HTTPURLResponse, http.statusCode == 409 {
                self.pending.removeAll() // outside the recorded shift — never accepted
            }
        }.resume()
    }
}
