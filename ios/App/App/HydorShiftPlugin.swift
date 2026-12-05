import Capacitor
import CoreLocation

/// Bridge between the web attendance layer and ShiftTracker.
/// startShift persists params in UserDefaults (empty args = boot re-arm, same
/// contract as Android) and asks for Always authorization when needed.
@objc(HydorShiftPlugin)
public class HydorShiftPlugin: CAPPlugin, CAPBridgedPlugin {

    public let identifier = "HydorShiftPlugin"
    public let jsName = "HydorShift"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startShift", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopShift", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isActive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestBgPermission", returnType: CAPPluginReturnPromise),
    ]

    private func put(_ call: CAPPluginCall, _ key: String, _ name: String) {
        if let v = call.getString(name), !v.isEmpty {
            UserDefaults.standard.set(v, forKey: key)
        }
    }

    @objc func startShift(_ call: CAPPluginCall) {
        put(call, "hydor_shift_apiBase", "apiBase")
        put(call, "hydor_shift_employeeId", "employeeId")
        put(call, "hydor_shift_employeeName", "employeeName")
        put(call, "hydor_shift_token", "token")
        let ud = UserDefaults.standard
        if ud.string(forKey: "hydor_shift_sessionId") == nil {
            ud.set("shift-\(Int(Date().timeIntervalSince1970 * 1000))", forKey: "hydor_shift_sessionId")
        }
        let status = CLLocationManager.authorizationStatus()
        switch status {
        case .notDetermined:
            CLLocationManager().requestWhenInUseAuthorization()
            // JS re-calls startShift after the user answers the first prompt
            call.resolve(["needsBackgroundPermission": true])
        case .authorizedWhenInUse:
            CLLocationManager().requestAlwaysAuthorization()
            call.resolve(["needsBackgroundPermission": true])
        case .authorizedAlways, .authorized:
            ShiftTracker.shared.start()
            call.resolve(["active": true])
        default:
            call.reject("location permission missing")
        }
    }

    @objc func stopShift(_ call: CAPPluginCall) {
        ShiftTracker.shared.stop()
        call.resolve()
    }

    @objc func isActive(_ call: CAPPluginCall) {
        call.resolve(["active": ShiftTracker.shared.isActive])
    }

    @objc func requestBgPermission(_ call: CAPPluginCall) {
        let status = CLLocationManager.authorizationStatus()
        if status == .authorizedWhenInUse || status == .notDetermined {
            CLLocationManager().requestAlwaysAuthorization()
        }
        // iOS answers asynchronously; JS follows up with another startShift,
        // which resolves to active:true once "Always" is granted.
        call.resolve(["granted": CLLocationManager.authorizationStatus() == .authorizedAlways])
    }
}
