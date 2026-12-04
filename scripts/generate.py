#!/usr/bin/env python3
"""Writes every product app's Product.json, app icon set, and project.yml from one table.

Run after changing PRODUCTS (needs Pillow):  python3 scripts/generate.py
Then on a Mac:  xcodegen generate && open Infinitum.xcodeproj
"""
from __future__ import annotations

import json
import os
import plistlib
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ISSUERS = ["https://id.cumuluscloud.app", "https://ru.id.cumuluscloud.app"]
# Every app and Safari extension target builds for iOS, iOS Simulator and macOS (see supportedDestinations).
SUPPORTED_PLATFORMS = "iphoneos iphonesimulator macosx"

# Cumulus ID client ids and origins: infinitum-nexus packages/cid/src/id-clients.ts.
# analytics: Amplitude page views + sessions for commercial products. Off for VEIL (privacy
# guarantee), internal tools and defense products, per the standing rule.
PRODUCTS = [
    dict(target="Scalvs", id="scalvs", name="SCALVS.ai",
         tagline="Build agents that research, write, code, sell and operate for you.",
         clientId="scalvs", home="https://scalvs.app", mirrors=["https://ru.scalvs.app"],
         inAppHosts=["www.scalvs.app"], analytics=True, category="public.app-category.productivity"),
    dict(target="Metatron", id="metatron", name="METATRON¹⁰⁰™",
         tagline="Every Infinitum product in one AI command center for your life, your home and your business.",
         clientId="metatron", home="https://mttrn.app", inAppHosts=["www.mttrn.app"], analytics=True,
         category="public.app-category.productivity"),
    dict(target="Architect", id="architect", name=":\\ARCHITECT\\™",
         tagline="Describe an outcome. Architect plans it, does it, and proves it is done.",
         clientId="architect", home="https://rchtch.app", inAppHosts=["www.rchtch.app", "cndctr.app", "www.cndctr.app"],
         signIn="system", returnURL="https://rchtch.app/cid-return?to=desktop", callbackScheme="architect",
         handoffFragment=True, analytics=True, safari="Architect",
         category="public.app-category.developer-tools"),
    dict(target="Fabric", id="fabric", name="FabriC++™",
         tagline="Secure communications: encrypted messaging, voice and video with private AI.",
         clientId="fabric", home="https://infinitumfabric.app", inAppHosts=["www.infinitumfabric.app"],
         analytics=True, category="public.app-category.social-networking", mark="F++"),
    dict(target="FirmWallet", id="firm-wallet", name="$FIRM Wallet™",
         tagline="Self-custody for Solana, Ethereum and Base, with a built-in exchange for every Infinitum product token.",
         clientId="firm-wallet", home="https://firmwallet.app", inAppHosts=["www.firmwallet.app"],
         analytics=True, category="public.app-category.finance", mark="$FIRM"),
    dict(target="Firmament", id="firmament", name="$Firmament Network™",
         tagline="$FIRM™ settles every Infinitum product token.",
         clientId="firmament", home="https://firmnetwork.app", inAppHosts=["www.firmnetwork.app"],
         analytics=True, category="public.app-category.finance", mark="FIRM"),
    dict(target="Veil", id="veil", name="VEIL</>™",
         tagline="Infinitum's free, Tor-first secure browser.",
         clientId="veil", home="https://infinitumveil.app", inAppHosts=["www.infinitumveil.app"],
         analytics=False, category="public.app-category.utilities"),
    dict(target="VeilVPN", id="veil-vpn", name="VEIL</>™ VPN",
         tagline="Free, private, shared. No logs, tracker blocking and Tor over VPN.",
         clientId="veil-vpn", home="https://infinitumveilvpn.app", inAppHosts=["www.infinitumveilvpn.app"],
         analytics=False, category="public.app-category.utilities"),
    dict(target="CumulusCloud", id="cumulus-cloud", name="Cumulus://Cloud",
         tagline="Storage, compute, and identity for the Infinitum ecosystem.",
         clientId="cumulus-ios", home="https://cumuluscloud.app", inAppHosts=["www.cumuluscloud.app"],
         analytics=True, category="public.app-category.utilities"),
    dict(target="Spectre", id="spectre", name="+SPCTR™",
         tagline="Intelligent CRM for the Infinitum ecosystem.",
         clientId="spectre-ios", home="https://spectre.infinitumcorporation.ai", inAppHosts=["www.spectre.infinitumcorporation.ai"],
         analytics=True, category="public.app-category.business"),
    dict(target="Gnosis", id="gnosis", name="{GNOSIS}™",
         tagline="Exposure-intelligence dashboard for tracking data exposure and identity metrics.",
         clientId="gnosis-ios", home="https://gnosis.infinitumcorporation.ai", inAppHosts=["www.gnosis.infinitumcorporation.ai"],
         analytics=True, category="public.app-category.utilities", mark="GNS"),
]

INK = (0x11, 0x18, 0x20)
MAC_SIZES = [(16, 1), (16, 2), (32, 1), (32, 2), (128, 1), (128, 2), (256, 1), (256, 2), (512, 1), (512, 2)]


def font(size: int) -> ImageFont.FreeTypeFont:
    for path in ["/System/Library/Fonts/HelveticaNeue.ttc", "/System/Library/Fonts/Helvetica.ttc",
                 "C:/Windows/Fonts/arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def master_icon(p: dict) -> Image.Image:
    """The product's real icon from Branding/, or a clean ink wordmark on white."""
    src = ROOT / "Branding" / f"{p['target']}.png"
    if src.exists():
        im = Image.open(src).convert("RGBA")
        canvas = Image.new("RGBA", im.size, (255, 255, 255, 255))
        canvas.alpha_composite(im)
        return canvas.convert("RGB").resize((1024, 1024), Image.LANCZOS)
    im = Image.new("RGB", (1024, 1024), (255, 255, 255))
    d = ImageDraw.Draw(im)
    mark = p.get("mark", p["name"][:2])
    size = 420 if len(mark) <= 3 else 300
    f = font(size)
    while d.textlength(mark, font=f) > 820:
        size -= 20
        f = font(size)
    box = d.textbbox((0, 0), mark, font=f)
    w, h = box[2] - box[0], box[3] - box[1]
    d.text(((1024 - w) / 2 - box[0], (1024 - h) / 2 - box[1]), mark, fill=INK, font=f)
    return im


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def privacy_manifest(p: dict) -> bytes:
    """Apps/<target>/PrivacyInfo.xcprivacy (App Store privacy manifest, store rules section 3).

    Declares what the app itself sends or stores: the Cumulus ID account email (every app signs
    in with Cumulus ID). Commercial products with analytics also declare Amplitude's page views
    and sessions and the Amplitude device id, both for analytics, neither linked to the user and
    neither used for tracking. No required-reason API is called from app code (the Amplitude SDK
    ships its own manifest), so the accessed-API list is empty. Confirm the data types before
    submission: they are inferred from the code, not from a store review.
    """
    collected = [{
        "NSPrivacyCollectedDataType": "NSPrivacyCollectedDataTypeEmailAddress",
        "NSPrivacyCollectedDataTypeLinked": True,
        "NSPrivacyCollectedDataTypeTracking": False,
        "NSPrivacyCollectedDataTypePurposes": ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
    }]
    if p["analytics"]:
        for kind in ("NSPrivacyCollectedDataTypeProductInteraction", "NSPrivacyCollectedDataTypeDeviceID"):
            collected.append({
                "NSPrivacyCollectedDataType": kind,
                "NSPrivacyCollectedDataTypeLinked": False,
                "NSPrivacyCollectedDataTypeTracking": False,
                "NSPrivacyCollectedDataTypePurposes": ["NSPrivacyCollectedDataTypePurposeAnalytics"],
            })
    manifest = {
        "NSPrivacyTracking": False,
        "NSPrivacyTrackingDomains": [],
        "NSPrivacyCollectedDataTypes": collected,
        "NSPrivacyAccessedAPITypes": [],
    }
    return plistlib.dumps(manifest, fmt=plistlib.FMT_XML, sort_keys=True)


def safari_privacy_manifest() -> bytes:
    """Extensions/<name>/PrivacyInfo.xcprivacy for the Safari Web Extension target (store rules section 3).

    App Store Connect checks every bundle in the archive, and the .appex is one of them. The
    extension signs in with Cumulus ID (cid.js) like the app does, so it declares the same account
    email. It has no analytics, no tracking and no required-reason API calls in its Swift handler.
    """
    manifest = {
        "NSPrivacyTracking": False,
        "NSPrivacyTrackingDomains": [],
        "NSPrivacyCollectedDataTypes": [{
            "NSPrivacyCollectedDataType": "NSPrivacyCollectedDataTypeEmailAddress",
            "NSPrivacyCollectedDataTypeLinked": True,
            "NSPrivacyCollectedDataTypeTracking": False,
            "NSPrivacyCollectedDataTypePurposes": ["NSPrivacyCollectedDataTypePurposeAppFunctionality"],
        }],
        "NSPrivacyAccessedAPITypes": [],
    }
    return plistlib.dumps(manifest, fmt=plistlib.FMT_XML, sort_keys=True)


def has_branding(p: dict) -> bool:
    """True when Branding/<target>.png holds the product's real icon art."""
    return (ROOT / "Branding" / f"{p['target']}.png").exists()


def app_icon(p: dict, catalog: Path) -> None:
    icon_dir = catalog / "AppIcon.appiconset"
    icon_dir.mkdir(parents=True, exist_ok=True)
    images = []
    keep_art = not has_branding(p) and (icon_dir / "icon-1024.png").exists()
    if keep_art:
        # No Branding/ source: the text placeholder would replace the icon art already in the
        # set. Keep the existing PNGs and say so, so the placeholder never ships by accident.
        print(f"warning: no Branding/{p['target']}.png; keeping the existing app icon in {icon_dir}",
              file=sys.stderr)
    else:
        if not has_branding(p):
            print(f"warning: no Branding/{p['target']}.png; writing a text placeholder icon", file=sys.stderr)
        master = master_icon(p)
        master.save(icon_dir / "icon-1024.png")
        for pt, scale in MAC_SIZES:
            px = pt * scale
            master.resize((px, px), Image.LANCZOS).save(icon_dir / f"mac-{pt}@{scale}x.png")
    images.append({"filename": "icon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"})
    for pt, scale in MAC_SIZES:
        images.append({"filename": f"mac-{pt}@{scale}x.png", "idiom": "mac", "scale": f"{scale}x",
                       "size": f"{pt}x{pt}"})
    write_json(icon_dir / "Contents.json", {"images": images, "info": {"author": "xcode", "version": 1}})
    write_json(catalog / "Contents.json", {"info": {"author": "xcode", "version": 1}})


def product_json(p: dict) -> dict:
    out = {
        "id": p["id"],
        "name": p["name"],
        "tagline": p["tagline"],
        "clientId": p["clientId"],
        "home": p["home"],
        "mirrors": p.get("mirrors", []),
        "issuers": ISSUERS,
        "inAppHosts": p.get("inAppHosts", []),
        "signIn": p.get("signIn", "embedded"),
        "analytics": p["analytics"],
        "handoffFragment": p.get("handoffFragment", False),
    }
    if p.get("returnURL"):
        out["returnURL"] = p["returnURL"]
        out["callbackScheme"] = p["callbackScheme"]
    if p.get("safari"):
        out["safariExtension"] = f"app.infinitum.{p['id']}.safari"
    return out


def yaml_str(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)


def project_yml() -> str:
    lines = [
        "# Generated by scripts/generate.py. Edit the PRODUCTS table there, not this file.",
        "name: Infinitum",
        "options:",
        "  bundleIdPrefix: app.infinitum",
        "  developmentLanguage: en",
        "  deploymentTarget:",
        '    iOS: "17.0"',
        '    macOS: "14.0"',
        "settings:",
        "  base:",
        '    MARKETING_VERSION: "1.0.0"',
        '    CURRENT_PROJECT_VERSION: "1"',
        '    SWIFT_VERSION: "5.0"',
        "    GENERATE_INFOPLIST_FILE: YES",
        "    CODE_SIGN_STYLE: Automatic",
        # Infinitum Corporation's Apple Developer team. Set in base, so every app and Safari
        # extension target inherits it. CI and install-mac.sh override it with an empty value.
        '    DEVELOPMENT_TEAM: "WBD4HHG5RP"',
        "    # Public Amplitude API key, passed at build time (CI: repo variable AMPLITUDE_API_KEY).",
        "    # Empty means no analytics. Never the secret key.",
        '    AMPLITUDE_API_KEY: ""',
        "    DEAD_CODE_STRIPPING: YES",
        "packages:",
        "  InfinitumKit:",
        "    path: Packages/InfinitumKit",
        "targets:",
    ]
    for p in PRODUCTS:
        t = p["target"]
        lines += [
            f"  {t}:",
            "    type: application",
            "    supportedDestinations: [iOS, macOS]",
            "    scheme: {}",
            "    sources:",
            "      - path: Shell",
            f"      - path: Apps/{t}",
            "    dependencies:",
            "      - package: InfinitumKit",
        ]
        if p.get("safari"):
            lines += [f"      - target: {t}Safari"]
        lines += [
            "    info:",
            f"      path: Generated/{t}-Info.plist",
            "      properties:",
            f"        CFBundleDisplayName: {yaml_str(p['name'])}",
        ]
        # Only commercial products with analytics get the key. VEIL (analytics=False) gets no
        # AmplitudeAPIKey at all, so AppModel reads nil and no Amplitude SDK is started.
        if p["analytics"]:
            lines += ["        AmplitudeAPIKey: $(AMPLITUDE_API_KEY)"]
        lines += [
            "        UILaunchScreen: {}",
            "        ITSAppUsesNonExemptEncryption: false",
        ]
        if p.get("callbackScheme"):
            lines += [
                "        CFBundleURLTypes:",
                f"          - CFBundleURLName: app.infinitum.{p['id']}.cid",
                f"            CFBundleURLSchemes: [{p['callbackScheme']}]",
            ]
        lines += [
            "    settings:",
            "      base:",
            f"        PRODUCT_NAME: {t}",
            f"        PRODUCT_BUNDLE_IDENTIFIER: app.infinitum.{p['id']}",
            # xcodegen 2.49 writes SUPPORTED_PLATFORMS = "" for supportedDestinations, and Xcode then
            # rejects every iOS destination ("platform doesn't match supported platforms"). Pin it.
            f'        SUPPORTED_PLATFORMS: "{SUPPORTED_PLATFORMS}"',
            "        ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon",
            '        TARGETED_DEVICE_FAMILY: "1,2"',
            "        SUPPORTS_MACCATALYST: NO",
            "        INFOPLIST_KEY_UIApplicationSceneManifest_Generation: YES",
            "        INFOPLIST_KEY_UIApplicationSupportsIndirectInputEvents: YES",
            f"        INFOPLIST_KEY_LSApplicationCategoryType: {p['category']}",
            "        ENABLE_APP_SANDBOX: YES",
            "        ENABLE_OUTGOING_NETWORK_CONNECTIONS: YES",
            "        ENABLE_HARDENED_RUNTIME: YES",
            # Each app embeds AmplitudeCore.framework in Contents/Frameworks. The iOS bundle
            # layout is @executable_path/Frameworks; a macOS bundle needs ../Frameworks, or
            # dyld cannot find the framework and the app crashes at launch.
            '        LD_RUNPATH_SEARCH_PATHS: "$(inherited) @executable_path/Frameworks"',
            '        "LD_RUNPATH_SEARCH_PATHS[sdk=macosx*]": "$(inherited) @executable_path/../Frameworks"',
        ]
        if p.get("safari"):
            e = p["safari"]
            lines += [
                f"  {t}Safari:",
                "    type: app-extension",
                "    supportedDestinations: [iOS, macOS]",
                "    sources:",
                f"      - path: Extensions/{e}/SafariWebExtensionHandler.swift",
                f"      - path: Extensions/{e}/Resources/manifest.json",
                "        buildPhase: resources",
                f"      - path: Extensions/{e}/PrivacyInfo.xcprivacy",
                "        buildPhase: resources",
            ]
            res = ROOT / "Extensions" / e / "Resources"
            for child in sorted(res.iterdir()) if res.exists() else []:
                if child.is_dir():
                    lines += [
                        f"      - path: Extensions/{e}/Resources/{child.name}",
                        "        type: folder",
                        "        buildPhase: resources",
                    ]
            lines += [
                "    info:",
                f"      path: Generated/{t}Safari-Info.plist",
                "      properties:",
                f"        CFBundleDisplayName: {yaml_str(p['name'])}",
                "        NSExtension:",
                "          NSExtensionPointIdentifier: com.apple.Safari.web-extension",
                "          NSExtensionPrincipalClass: $(PRODUCT_MODULE_NAME).SafariWebExtensionHandler",
                "    settings:",
                "      base:",
                f"        PRODUCT_NAME: {t}Safari",
                f"        PRODUCT_BUNDLE_IDENTIFIER: app.infinitum.{p['id']}.safari",
                f'        SUPPORTED_PLATFORMS: "{SUPPORTED_PLATFORMS}"',
                '        TARGETED_DEVICE_FAMILY: "1,2"',
                "        SUPPORTS_MACCATALYST: NO",
                "        SKIP_INSTALL: YES",
                "        ENABLE_APP_SANDBOX: YES",
                "        ENABLE_OUTGOING_NETWORK_CONNECTIONS: YES",
                "        ENABLE_HARDENED_RUNTIME: YES",
            ]
    return "\n".join(lines) + "\n"


def main() -> int:
    for p in PRODUCTS:
        app = ROOT / "Apps" / p["target"]
        write_json(app / "Product.json", product_json(p))
        (app / "PrivacyInfo.xcprivacy").write_bytes(privacy_manifest(p))
        if p.get("safari"):
            (ROOT / "Extensions" / p["safari"] / "PrivacyInfo.xcprivacy").write_bytes(safari_privacy_manifest())
        app_icon(p, app / "Assets.xcassets")
    (ROOT / "project.yml").write_text(project_yml(), encoding="utf-8")
    print(f"Wrote {len(PRODUCTS)} apps and project.yml")
    return 0


if __name__ == "__main__":
    sys.exit(main())
