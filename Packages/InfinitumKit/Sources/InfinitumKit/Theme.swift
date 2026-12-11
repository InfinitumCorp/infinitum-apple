import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Infinitum house style: paper, ink, and greys only. Accent is ink.
/// Headings are Helvetica Neue at weight 400. No blue, purple, or other hue.
public enum Theme {
    public static let paper = adaptive(light: Palette.paper, dark: Palette.paperDark)
    public static let ink = adaptive(light: Palette.ink, dark: Palette.inkDark)
    public static let ink2 = adaptive(light: Palette.ink2, dark: Palette.ink2Dark)
    public static let muted = adaptive(light: Palette.muted, dark: Palette.mutedDark)
    public static let line = adaptive(light: Palette.line, dark: Palette.lineDark)
    public static let hairline = adaptive(light: Palette.hairline, dark: Palette.hairlineDark)
    public static let subtle = adaptive(light: Palette.subtle, dark: Palette.subtleDark)
    public static let accentSoft = adaptive(light: Palette.accentSoft, dark: Palette.accentSoftDark)
    /// Same color as ink, in both appearances.
    public static let accent = ink

    /// Status is grey, told apart by weight, border, and fill.
    public static let ok = ink
    public static let okSoft = subtle
    public static let warn = muted
    public static let warnSoft = accentSoft
    public static let fail = adaptive(light: Palette.fail, dark: Palette.failDark)
    public static let failSoft = line

    public enum Radius {
        public static let xs: CGFloat = 6
        public static let sm: CGFloat = 8
        public static let md: CGFloat = 12
        public static let lg: CGFloat = 16
        public static let xl: CGFloat = 24
        public static let pill: CGFloat = 999
    }

    public static func font(_ size: CGFloat, weight: Font.Weight = .regular) -> Font {
        .custom("Helvetica Neue", size: size).weight(weight)
    }

    /// Tight heading tracking. Large titles sit near −4.5%, smaller ones near −3.5% / −2%.
    static func headingTracking(_ size: CGFloat) -> CGFloat {
        let em: CGFloat = size >= 32 ? -0.045 : (size >= 22 ? -0.035 : -0.02)
        return em * size
    }
}

/// Light hex values are the house tokens. Dark values are the same greys on near-black.
enum Palette {
    static let paper: UInt32 = 0xFFFFFF
    static let ink: UInt32 = 0x111820
    static let ink2: UInt32 = 0x232C36
    static let muted: UInt32 = 0x52606B
    static let line: UInt32 = 0xD6DCE1
    static let hairline: UInt32 = 0xEBEFF2
    static let subtle: UInt32 = 0xF4F6F8
    static let accentSoft: UInt32 = 0xE9ECEF
    static let fail: UInt32 = 0x000000

    static let paperDark: UInt32 = 0x0E1114
    static let inkDark: UInt32 = 0xE7EDF2
    static let ink2Dark: UInt32 = 0xC5CED6
    static let mutedDark: UInt32 = 0x8B97A3
    static let lineDark: UInt32 = 0x2C343D
    static let hairlineDark: UInt32 = 0x1C232B
    static let subtleDark: UInt32 = 0x171C22
    static let accentSoftDark: UInt32 = 0x232A32
    static let failDark: UInt32 = 0xFFFFFF
}

/// Full-width button. Primary is solid ink; secondary is paper with a 1px ink outline. Radius 12.
struct InkButtonStyle: ButtonStyle {
    var primary: Bool

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: Theme.Radius.md, style: .continuous)
        configuration.label
            .font(Theme.font(16, weight: .medium))
            .frame(maxWidth: .infinity, minHeight: 52)
            .foregroundStyle(primary ? Theme.paper : Theme.ink)
            .background(primary ? Theme.ink : Theme.paper, in: shape)
            .overlay(shape.strokeBorder(Theme.ink, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .contentShape(shape)
    }
}

private func adaptive(light: UInt32, dark: UInt32) -> Color {
    #if os(iOS)
    Color(uiColor: UIColor { traits in
        uiColor(traits.userInterfaceStyle == .dark ? dark : light)
    })
    #elseif os(macOS)
    Color(nsColor: NSColor(name: NSColor.Name("infinitum.\(light).\(dark)"), dynamicProvider: { appearance in
        let darkMode = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        return nsColor(darkMode ? dark : light)
    }))
    #else
    Color(red: channel(light, 16), green: channel(light, 8), blue: channel(light, 0))
    #endif
}

private func channel(_ hex: UInt32, _ shift: UInt32) -> CGFloat {
    CGFloat((hex >> shift) & 0xFF) / 255
}

#if os(iOS)
private func uiColor(_ hex: UInt32) -> UIColor {
    UIColor(red: channel(hex, 16), green: channel(hex, 8), blue: channel(hex, 0), alpha: 1)
}
#elseif os(macOS)
private func nsColor(_ hex: UInt32) -> NSColor {
    NSColor(srgbRed: channel(hex, 16), green: channel(hex, 8), blue: channel(hex, 0), alpha: 1)
}
#endif
