#!/usr/bin/env python3
"""Generate the public Disaylix catalogs from existing release artifacts."""

import argparse
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
from zipfile import BadZipFile, ZipFile


RELEASES = "https://github.com/JossDavid026/subsonic-player-ios/releases"
APPLICATION_ID = "com.subsonic.player"
SOURCE_IDENTIFIER = "com.subsonic.player.source"
MOBILE_PERMISSION = "android.permission.FOREGROUND_SERVICE_DATA_SYNC"
SAFE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
NUMERIC_VERSION = re.compile(r"[0-9]{1,9}(?:\.[0-9]{1,9}){0,7}")
ICON_NAME = "disaylix-icon.png"


def execute(tool, *arguments):
    return subprocess.run([tool, *arguments], check=True, text=True, capture_output=True).stdout


def artifact(path, asset_base):
    digest = sha256()
    size = 0
    with path.open("rb") as binary:
        for block in iter(lambda: binary.read(1024 * 1024), b""):
            size += len(block)
            digest.update(block)
    if not 0 < size < 2**31:
        raise ValueError(f"Tamaño fuera del límite de GitHub Releases en {path.name}")
    return {"downloadURL": f"{asset_base}/{path.name}", "size": size, "sha256": digest.hexdigest()}


def android_release(path, track, args, asset_base, notes):
    execute(args.apksigner, "verify", str(path))
    badging = execute(args.aapt2, "dump", "badging", str(path))
    package_line = re.search(r"^package: (.*)$", badging, re.MULTILINE)
    package = dict(re.findall(r"([A-Za-z]+)='([^']*)'", package_line[1])) if package_line else {}
    sdk = re.search(r"^(?:minSdkVersion|sdkVersion):'([0-9]+)'", badging, re.MULTILINE)
    native_code = re.search(r"^native-code: (.*)$", badging, re.MULTILINE)
    abis = re.findall(r"'([^']+)'", native_code[1]) if native_code else []
    permissions = re.findall(r"^uses-permission: name='([^']+)'", badging, re.MULTILINE)
    version_code = int(package.get("versionCode", "0")) + (int(package.get("versionCodeMajor", "0")) << 32)
    if (package.get("name") != APPLICATION_ID or not package.get("versionName") or package.get("split") or
            "application-debuggable" in badging or not 0 < version_code < 2**53 or
            not sdk or int(sdk[1]) < 1 or not abis):
        raise ValueError(f"Identificador, versión, SDK mínimo o ABIs inválidos en {path.name}")
    if (MOBILE_PERMISSION in permissions) != (track == "mobile"):
        raise ValueError(f"{path.name} no corresponde al canal Android {track}")
    return {
        "applicationId": package["name"], "version": package["versionName"], "versionCode": version_code,
        "minSdkVersion": int(sdk[1]), "abis": abis, **artifact(path, asset_base), "notes": notes,
    }


def read_ipa_plist(path):
    with ZipFile(path) as ipa:
        matches = [entry for entry in ipa.infolist() if re.fullmatch(r"Payload/[^/]+\.app/Info\.plist", entry.filename)]
        if len(matches) != 1 or matches[0].file_size > 1024 * 1024:
            raise ValueError("El IPA debe contener un Info.plist válido de una sola app principal")
        with ipa.open(matches[0]) as file:
            info = plistlib.load(file)
    if not isinstance(info, dict):
        raise ValueError("El Info.plist del IPA debe ser un diccionario")
    return info


def ios_release(path, args, asset_base, notes):
    info = read_ipa_plist(path)
    name = info.get("CFBundleDisplayName") or info.get("CFBundleName")
    bundle_id = info.get("CFBundleIdentifier")
    version = info.get("CFBundleShortVersionString")
    build_version = info.get("CFBundleVersion")
    minimum_os = info.get("MinimumOSVersion")
    if bundle_id != APPLICATION_ID or not isinstance(name, str) or not name.strip() or "$(" in name:
        raise ValueError("Nombre o identificador inesperado en el Info.plist del IPA")
    if any(not isinstance(value, str) or not NUMERIC_VERSION.fullmatch(value)
           for value in (version, build_version, minimum_os)):
        raise ValueError("El IPA debe declarar versión, build y versión mínima de iOS numéricos")
    binary = artifact(path, asset_base)
    release = {
        "version": version, "buildVersion": build_version, "date": args.release_date,
        "localizedDescription": notes, "minOSVersion": minimum_os, **binary,
    }
    app = {
        "name": name, "bundleIdentifier": bundle_id, "developerName": args.developer_name,
        "localizedDescription": args.app_description, "version": version, "versionDate": args.release_date,
        "versionDescription": notes, "downloadURL": binary["downloadURL"], "size": binary["size"],
        "iconURL": f"{asset_base}/{ICON_NAME}", "versions": [release],
    }
    manifest_entry = {
        "bundleIdentifier": bundle_id, "version": version, "buildVersion": build_version,
        "minOSVersion": minimum_os, **binary, "notes": notes,
    }
    return manifest_entry, app


def serialize(data):
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def generate(args):
    if not SAFE_NAME.fullmatch(args.tag):
        raise ValueError("Usa una etiqueta de GitHub con letras, números, punto, guion o guion bajo")
    if date.fromisoformat(args.release_date).isoformat() != args.release_date:
        raise ValueError("La fecha de publicación debe tener formato AAAA-MM-DD")
    if not args.developer_name.strip() or not args.app_description.strip():
        raise ValueError("Indica el nombre del desarrollador y la descripción de la aplicación")
    notes = args.notes_file.read_text(encoding="utf-8").strip()
    if not notes:
        raise ValueError("Proporciona las notas de esta entrega")
    with args.icon.open("rb") as icon:
        if icon.read(8) != b"\x89PNG\r\n\x1a\n":
            raise ValueError("El icono de SideStore debe ser un PNG")

    asset_names = {ICON_NAME}
    assets = [(args.ipa, ".ipa")] + [(apk, ".apk") for apk in args.apk_mobile + args.apk_tv]
    for path, extension in assets:
        if not SAFE_NAME.fullmatch(path.name) or path.suffix != extension or path.name.lower() in asset_names:
            raise ValueError(f"Nombre de archivo inválido o repetido para GitHub Releases: {path.name}")
        asset_names.add(path.name.lower())

    asset_base = f"{RELEASES}/download/{args.tag}"
    android = {
        track: [android_release(path, track, args, asset_base, notes) for path in sorted(paths, key=lambda p: p.name)]
        for track, paths in (("mobile", args.apk_mobile), ("tv", args.apk_tv))
    }
    ios, app = ios_release(args.ipa, args, asset_base, notes)
    manifest = serialize({"schemaVersion": 1, "android": android, "ios": ios})
    source = serialize({
        "name": "Disaylix", "identifier": SOURCE_IDENTIFIER,
        "sourceURL": f"{RELEASES}/latest/download/apps.json", "apps": [app],
    })
    if len(manifest.encode("utf-8")) > 256 * 1024:
        raise ValueError("El manifiesto supera 256 KiB. Acorta las notas de la entrega")

    args.output_dir.mkdir(parents=True, exist_ok=False)
    (args.output_dir / "manifest.json").write_text(manifest, encoding="utf-8")
    (args.output_dir / "apps.json").write_text(source, encoding="utf-8")
    shutil.copyfile(args.icon, args.output_dir / ICON_NAME)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apk-mobile", action="append", required=True, type=Path)
    parser.add_argument("--apk-tv", action="append", required=True, type=Path)
    for name in ("ipa", "icon", "notes-file", "output-dir"):
        parser.add_argument(f"--{name}", required=True, type=Path)
    for name in ("tag", "release-date", "developer-name", "app-description"):
        parser.add_argument(f"--{name}", required=True)
    parser.add_argument("--aapt2", default="aapt2")
    parser.add_argument("--apksigner", default="apksigner")
    args = parser.parse_args()
    try:
        generate(args)
    except subprocess.CalledProcessError as error:
        parser.exit(1, f"Error de {error.cmd[0]}: {error.stderr or error.stdout}\n")
    except (OSError, ValueError, BadZipFile, plistlib.InvalidFileException) as error:
        parser.exit(1, f"Error: {error}\n")


if __name__ == "__main__":
    main()
