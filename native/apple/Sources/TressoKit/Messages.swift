import Foundation

extension TressoError {
    /// The words to show for the error, as the core phrases them.
    public var message: String {
        switch self {
        case .NotSignedIn:
            String(localized: "Not signed in.")
        case .SessionEnded:
            String(localized: "Your sign-in has expired. Sign in again.")
        case .NoSignInUnderWay:
            String(localized: "No sign-in is under way.")
        case let .OAuth(message, _), let .Transport(message), let .InvalidAnswer(message), let .Storage(message),
             let .InvalidInput(message):
            message
        case let .Server(status):
            String(localized: "The server answered with HTTP \(status).")
        }
    }
}
