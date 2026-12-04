# Release notes (Apple apps)

One line per user-visible change, newest first. Each line has a test or guard behind it.

## Unreleased

- Shortcuts: "Open <product> Privacy Policy" opens the product's public privacy policy from the Shortcuts app and Siri, signed out. Only https policy pages without credentials are opened. (`ProductShortcut.privacyPolicyURL`, `OpenPrivacyPolicyIntent`, `ProductShortcutTests`, `scripts/test_shortcut_availability.py`)
- Share: the account menu has "Share Page", which shares the public page you are reading, or the product home page when the current page is private (sign-in, account, settings, API or any query). (`Continuity.shareLink`, `ContinuityTests`)
- Shortcuts: "Open <product>" opens the app's public home page from the Shortcuts app and Siri, signed out. Needs iOS 18 or macOS 15. It never opens a page with credentials or a private path. (`ProductShortcut`, `OpenProductIntent`, `ProductShortcutTests`, `scripts/test_shortcut_availability.py`)
- Spotlight: every Infinitum app adds its public name, tagline and home page to the device search index, so searching an app's name finds it. No account data or private pages are indexed. (`SpotlightIndexer`, `SpotlightIndexerTests`)
- Handoff: the product page you are reading can be opened on your other Apple devices. Sign-in, account, settings and API pages, and any query or fragment, stay on this device. (`ContinuityActivity`, `ContinuityTests`, `scripts/test_continuity_activity.py`)
