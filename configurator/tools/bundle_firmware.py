"""Copies built firmware into configurator/firmware/ with a manifest, so the web updater can
offer it. Run from the repo root after building, e.g.

    pio run -e frame1 -e frame1_bootloader -e frame1_tester
    python configurator/tools/bundle_firmware.py

Controllers whose build output is missing are skipped (the page then only offers "use a file").
The flash addresses live in configurator/js/layouts.js; this only says which file is which.
"""
import configparser
import datetime
import hashlib
import json
import os
import shutil
import subprocess

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "configurator", "firmware")

# id (matches LAYOUTS in js/layouts.js) -> PlatformIO envs for the app, the boot stub and,
# optionally, a button tester (a diagnostic app the troubleshooting page can install).
DEVICES = {
    "frame1": {"name": "Frame1", "app": "frame1", "boot": "frame1_bootloader", "tester": "frame1_tester"},
}


def bundle(device_id, part, env):
    src = os.path.join(ROOT, ".pio", "build", env, "firmware.bin")
    if not os.path.exists(src):
        return None
    data = strip_dfu_suffix(open(src, "rb").read())
    name = f"{device_id}-{part}.bin"
    open(os.path.join(OUT, name), "wb").write(data)
    return {"file": name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def strip_dfu_suffix(data):
    """PlatformIO's dfu upload support appends a 16-byte DFU suffix (USB IDs, "UFD", CRC) to
    firmware.bin. It's not part of the image; drop it so it isn't written to flash."""
    if len(data) > 16 and data[-8:-5] == b"UFD" and data[-5] >= 16 and data[-5] < len(data):
        return data[:-data[-5]]
    return data


def firmware_version():
    ini = configparser.ConfigParser(interpolation=None, strict=False)
    ini.read(os.path.join(ROOT, "platformio.ini"))
    return ini.get("env", "custom_firmware_version", fallback="unknown")


def git_commit():
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True,
                              text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return ""


def main():
    shutil.rmtree(OUT, ignore_errors=True)
    os.makedirs(OUT)
    manifest = {
        "version": firmware_version(),
        "commit": git_commit(),
        "built": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d"),
        "devices": {},
    }
    for device_id, device in DEVICES.items():
        entry = {"name": device["name"]}
        for part in ("app", "boot"):
            entry[part] = bundle(device_id, part, device[part])
        if not entry["app"] or not entry["boot"]:
            print(f"skipped {device_id}: build output missing")
            continue
        tester = device.get("tester") and bundle(device_id, "tester", device["tester"])
        if tester:
            entry["tester"] = tester
        manifest["devices"][device_id] = entry
        print(f"bundled {device_id}: app {entry['app']['size']} B, boot stub {entry['boot']['size']} B"
              + (f", button tester {tester['size']} B" if tester else ""))
    with open(os.path.join(OUT, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=2)


if __name__ == "__main__":
    main()
