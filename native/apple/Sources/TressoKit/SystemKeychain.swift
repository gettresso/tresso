import Foundation
import Security

/// The core's secure store on Apple platforms: one generic password item per key, under one service.
///
/// On iOS the items live in the data protection keychain, stay on this device (`ThisDeviceOnly`) and are readable
/// after the first unlock, so a sync in the background works. On macOS this spike sets no
/// `kSecUseDataProtectionKeychain`, so the items go to the login keychain, where the accessibility attribute has no
/// effect and access is decided per program (an ad-hoc signed rebuild is another program and gets asked). The data
/// protection keychain on macOS needs a keychain access group entitlement, so it comes with a signed build in piece
/// 2.1 of docs/native/PROPOSAL.md.
///
/// The core calls it from inside its futures, on the thread of the Swift task that awaits the core: TressoKit's
/// methods are nonisolated, so that is never the main thread, which matters when the system asks to unlock.
public final class SystemKeychain: Keychain {
    private let service: String

    /// - Parameter service: the keychain service, such as the app's bundle identifier.
    public init(service: String) {
        self.service = service
    }

    public func load(key: String) throws -> String? {
        var query = baseQuery(key)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data, let value = String(data: data, encoding: .utf8) else {
                throw KeychainError.Refused(message: "The keychain item is not text.")
            }
            return value
        case errSecItemNotFound:
            return nil
        default:
            throw Self.refusal(status)
        }
    }

    public func save(key: String, value: String) throws {
        let data = Data(value.utf8)
        let update = SecItemUpdate(baseQuery(key) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        switch update {
        case errSecSuccess:
            return
        case errSecItemNotFound:
            var item = baseQuery(key)
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let add = SecItemAdd(item as CFDictionary, nil)
            guard add == errSecSuccess else { throw Self.refusal(add) }
        default:
            throw Self.refusal(update)
        }
    }

    public func remove(key: String) throws {
        let status = SecItemDelete(baseQuery(key) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Self.refusal(status) }
    }

    private func baseQuery(_ key: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: key,
        ]
    }

    private static func refusal(_ status: OSStatus) -> KeychainError {
        let message = SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error \(status)."
        return KeychainError.Refused(message: message)
    }
}
